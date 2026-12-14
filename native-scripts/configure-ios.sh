#!/usr/bin/env bash
set -euo pipefail

# Capacitor 9 generates a Swift Package Manager Xcode project. It does not
# create a CocoaPods Podfile or App.xcworkspace in the default configuration.
APP_DIR="ios/App/App"
PROJECT="ios/App/App.xcodeproj"
PLIST="${APP_DIR}/Info.plist"
DELEGATE="${APP_DIR}/AppDelegate.swift"

if [[ ! -d "$PROJECT" || ! -f "$PLIST" ]]; then
  echo "Capacitor 9 iOS project is incomplete. Expected $PROJECT and $PLIST." >&2
  find ios/App -maxdepth 4 -print 2>/dev/null || true
  exit 1
fi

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
    "CFBundleShortVersionString": "1.2.5",
    "CFBundleVersion": "125",
})
url_types = info.setdefault("CFBundleURLTypes", [])
if not any("deranepal" in item.get("CFBundleURLSchemes", []) for item in url_types):
    url_types.append({"CFBundleURLName": "np.com.deranepal.app", "CFBundleURLSchemes": ["deranepal"]})
with path.open("wb") as file:
    plistlib.dump(info, file, sort_keys=False)
PYPLIST

FIREBASE_PLIST="native-config/ios/GoogleService-Info.plist"
if [[ ! -f "$FIREBASE_PLIST" ]]; then
  echo "iOS Firebase client config is not present; native build will continue without iOS FCM registration."
  exit 0
fi

if [[ ! -f "$DELEGATE" ]]; then
  echo "Capacitor 9 AppDelegate.swift is missing; cannot configure iOS Firebase Messaging." >&2
  exit 1
fi

BUNDLE_ID=$(/usr/libexec/PlistBuddy -c 'Print :BUNDLE_ID' "$FIREBASE_PLIST")
if [[ "$BUNDLE_ID" != "np.com.deranepal.app" ]]; then
  echo "GoogleService-Info.plist BUNDLE_ID must be np.com.deranepal.app (found: $BUNDLE_ID)." >&2
  exit 1
fi

mkdir -p "$APP_DIR"
cp "$FIREBASE_PLIST" "${APP_DIR}/GoogleService-Info.plist"

# Firebase 13 is Swift Package Manager only and supports the Xcode toolchain
# required by Capacitor 9. Link FirebaseCore + FirebaseMessaging to the App target.
gem install xcodeproj --no-document
ruby - <<'RUBY'
require 'xcodeproj'

project_path = 'ios/App/App.xcodeproj'
project = Xcodeproj::Project.open(project_path)
target = project.targets.find { |item| item.name == 'App' }
raise 'Could not find the iOS App target.' unless target

firebase_url = 'https://github.com/firebase/firebase-ios-sdk'
package = project.root_object.package_references.find do |reference|
  reference.respond_to?(:repositoryURL) && reference.repositoryURL == firebase_url
end
unless package
  package = project.new(Xcodeproj::Project::Object::XCRemoteSwiftPackageReference)
  package.repositoryURL = firebase_url
  package.requirement = { 'kind' => 'upToNextMajorVersion', 'minimumVersion' => '13.3.0' }
  project.root_object.package_references << package
end

%w[FirebaseCore FirebaseMessaging].each do |product_name|
  dependency = target.package_product_dependencies.find do |item|
    item.product_name == product_name
  end
  unless dependency
    dependency = project.new(Xcodeproj::Project::Object::XCSwiftPackageProductDependency)
    dependency.package = package
    dependency.product_name = product_name
    target.package_product_dependencies << dependency
    build_file = project.new(Xcodeproj::Project::Object::PBXBuildFile)
    build_file.product_ref = dependency
    target.frameworks_build_phase.files << build_file
  end
end

app_group = project.main_group.find_subpath('App', true)
plist_ref = app_group.files.find { |file| file.path == 'GoogleService-Info.plist' } || app_group.new_file('GoogleService-Info.plist')
unless target.resources_build_phase.files_references.include?(plist_ref)
  target.resources_build_phase.add_file_reference(plist_ref)
end

entitlements_name = 'App.entitlements'
entitlements_ref = app_group.files.find { |file| file.path == entitlements_name } || app_group.new_file(entitlements_name)
target.build_configurations.each do |configuration|
  configuration.build_settings['CODE_SIGN_ENTITLEMENTS'] = 'App/App.entitlements'
end
project.root_object.attributes['TargetAttributes'] ||= {}
project.root_object.attributes['TargetAttributes'][target.uuid] ||= {}
project.root_object.attributes['TargetAttributes'][target.uuid]['SystemCapabilities'] ||= {}
project.root_object.attributes['TargetAttributes'][target.uuid]['SystemCapabilities']['com.apple.Push'] = { 'enabled' => '1' }
project.save
RUBY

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

python3 - <<'PYSWIFT'
from pathlib import Path
import re

path = Path('ios/App/App/AppDelegate.swift')
swift = path.read_text(encoding='utf-8')

for module in ('FirebaseCore', 'FirebaseMessaging'):
    if f'import {module}' not in swift:
        if 'import Capacitor' in swift:
            swift = swift.replace('import Capacitor', f'import Capacitor\nimport {module}', 1)
        else:
            swift = f'import {module}\n' + swift

if 'FirebaseApp.configure()' not in swift:
    launch = re.compile(
        r'(func application\(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: \[UIApplication\.LaunchOptionsKey: Any\]\?\) -> Bool \{\s*)return true',
        re.S,
    )
    swift, count = launch.subn(r'\1FirebaseApp.configure()\n        return true', swift, count=1)
    if count != 1:
        raise SystemExit('Could not locate the Capacitor 9 AppDelegate launch callback for Firebase initialization.')

push_methods = '''

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Messaging.messaging().apnsToken = deviceToken
        Messaging.messaging().token { token, error in
            if let error = error {
                NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
            } else if let token = token {
                NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: token)
            }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
'''
if 'didRegisterForRemoteNotificationsWithDeviceToken' not in swift:
    closing = swift.rfind('}')
    if closing < 0:
        raise SystemExit('Could not locate the closing AppDelegate class brace.')
    swift = swift[:closing] + push_methods + swift[closing:]

path.write_text(swift, encoding='utf-8')
PYSWIFT

echo "Configured iOS camera/location permissions and version. Firebase Messaging was linked with Swift Package Manager."
