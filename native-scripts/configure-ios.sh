#!/usr/bin/env bash
set -euo pipefail

APP_DIR="ios/App/App"
PLIST="${APP_DIR}/Info.plist"
PODFILE="ios/App/Podfile"
DELEGATE="${APP_DIR}/AppDelegate.swift"

[[ -f "$PLIST" && -f "$PODFILE" && -f "$DELEGATE" ]] || {
  echo "Capacitor iOS project was not generated." >&2
  exit 1
}

python3 - <<'PYPLIST'
from pathlib import Path
import plistlib
path = Path("ios/App/App/Info.plist")
with path.open("rb") as file:
    info = plistlib.load(file)
info.update({
    "NSCameraUsageDescription": "Dera Nepal uses the camera when you choose to take a property or profile photograph.",
    "NSPhotoLibraryUsageDescription": "Dera Nepal uses your photo library when you choose photographs for a listing or your profile.",
    "NSLocationWhenInUseUsageDescription": "Dera Nepal uses your approximate location to find rental spaces nearby and place a listing on the map.",
    "CFBundleShortVersionString": "1.2.1",
    "CFBundleVersion": "121",
})
url_types = info.setdefault("CFBundleURLTypes", [])
if not any("deranepal" in item.get("CFBundleURLSchemes", []) for item in url_types):
    url_types.append({"CFBundleURLName": "np.com.deranepal.app", "CFBundleURLSchemes": ["deranepal"]})
with path.open("wb") as file:
    plistlib.dump(info, file, sort_keys=False)
PYPLIST

FIREBASE_PLIST="native-config/ios/GoogleService-Info.plist"
if [[ ! -f "$FIREBASE_PLIST" ]]; then
  echo "iOS Firebase client config is absent; building the iOS app without FCM registration."
  exit 0
fi

BUNDLE_ID=$(/usr/libexec/PlistBuddy -c 'Print :BUNDLE_ID' "$FIREBASE_PLIST")
if [[ "$BUNDLE_ID" != "np.com.deranepal.app" ]]; then
  echo "GoogleService-Info.plist BUNDLE_ID must be np.com.deranepal.app (found: $BUNDLE_ID)." >&2
  exit 1
fi

install -D "$FIREBASE_PLIST" "${APP_DIR}/GoogleService-Info.plist"
gem install xcodeproj --no-document

python3 - <<'PY'
from pathlib import Path
import re

podfile = Path("ios/App/Podfile")
text = podfile.read_text(encoding="utf-8")
if "pod 'FirebaseMessaging'" not in text:
    target = re.search(r"(?ms)(^target ['\"]App['\"] do\s*\n)(.*?)(^end\s*$)", text)
    if not target:
        raise SystemExit("Could not find the App target in the generated iOS Podfile.")
    body = target.group(2)
    if "capacitor_pods" not in body:
        raise SystemExit("Generated Podfile does not contain capacitor_pods; cannot safely add FirebaseMessaging.")
    body = re.sub(r"(capacitor_pods\s*\n)", r"\1  pod 'FirebaseMessaging'\n", body, count=1)
    text = text[:target.start(2)] + body + text[target.end(2):]
    podfile.write_text(text, encoding="utf-8")

app_delegate = Path("ios/App/App/AppDelegate.swift")
swift = app_delegate.read_text(encoding="utf-8")
if "import FirebaseCore" not in swift:
    swift = swift.replace("import Capacitor", "import Capacitor\nimport FirebaseCore\nimport FirebaseMessaging", 1)
if "FirebaseApp.configure()" not in swift:
    launch = re.compile(r"(func application\(_ application: UIApplication, didFinishLaunchingWithOptions.*?-> Bool \{\s*)return true", re.S)
    swift, count = launch.subn(r"\1FirebaseApp.configure()\n    return true", swift, count=1)
    if count != 1:
        raise SystemExit("Could not locate the iOS app launch method for Firebase initialization.")
if "didRegisterForRemoteNotificationsWithDeviceToken" not in swift:
    methods = '''\n\n  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {\n    Messaging.messaging().apnsToken = deviceToken\n    Messaging.messaging().token { token, error in\n      if let error = error {\n        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)\n      } else if let token = token {\n        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: token)\n      }\n    }\n  }\n\n  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {\n    NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)\n  }\n'''
    closing = swift.rfind("}")
    if closing < 0:
        raise SystemExit("Could not locate the closing AppDelegate class brace.")
    swift = swift[:closing] + methods + swift[closing:]
app_delegate.write_text(swift, encoding="utf-8")
PY

# Capacitor 9 uses explicit Firebase Messaging callbacks when method swizzling is disabled.
python3 - <<'PYPLIST'
from pathlib import Path
import plistlib
path = Path("ios/App/App/Info.plist")
with path.open("rb") as file:
    info = plistlib.load(file)
info["FirebaseAppDelegateProxyEnabled"] = False
with path.open("wb") as file:
    plistlib.dump(info, file, sort_keys=False)
PYPLIST

cat > "${APP_DIR}/App.entitlements" <<'ENTITLEMENTS'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>aps-environment</key>
  <string>development</string>
</dict>
</plist>
ENTITLEMENTS

ruby - <<'RUBY'
require 'xcodeproj'
project = Xcodeproj::Project.open('ios/App/App.xcodeproj')
group = project.main_group.find_subpath('App', true)
%w[GoogleService-Info.plist App.entitlements].each do |name|
  group.files.find { |file| file.path == name } || group.new_file(name)
end
target = project.targets.find { |item| item.name == 'App' }
raise 'Could not find iOS App target' unless target
plist_ref = group.files.find { |file| file.path == 'GoogleService-Info.plist' }
target.resources_build_phase.add_file_reference(plist_ref, true)
target.build_configurations.each do |configuration|
  configuration.build_settings['CODE_SIGN_ENTITLEMENTS'] = 'App/App.entitlements'
end
project.save
RUBY

echo "Configured iOS Firebase Messaging, APNs callbacks, entitlements and app permissions."
