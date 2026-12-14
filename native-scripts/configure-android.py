#!/usr/bin/env python3
"""Apply Dera Nepal Android permissions, notification defaults and deep link."""
from pathlib import Path
import xml.etree.ElementTree as ET

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)
A = f"{{{ANDROID_NS}}}"
manifest_path = Path("android/app/src/main/AndroidManifest.xml")
if not manifest_path.exists():
    raise SystemExit("Capacitor AndroidManifest.xml was not generated.")

tree = ET.parse(manifest_path)
root = tree.getroot()

permissions = (
    "android.permission.INTERNET",
    "android.permission.VIBRATE",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.CAMERA",
)
existing_permissions = {node.get(A + "name") for node in root.findall("uses-permission")}
application = root.find("application")
if application is None:
    raise SystemExit("Android manifest is missing its application element.")

for permission in permissions:
    if permission not in existing_permissions:
        node = ET.Element("uses-permission")
        node.set(A + "name", permission)
        root.insert(list(root).index(application), node)

# FCM uses this icon for notification payloads shown while the app is backgrounded.
icon_meta = "com.google.firebase.messaging.default_notification_icon"
channel_meta = "com.google.firebase.messaging.default_notification_channel_id"
for key, value in (
    (icon_meta, "@drawable/dera_notification"),
    (channel_meta, "dera_updates"),
):
    if not any(meta.get(A + "name") == key for meta in application.findall("meta-data")):
        meta = ET.SubElement(application, "meta-data")
        meta.set(A + "name", key)
        meta.set(A + "value", value)

# Add the deep-link scheme to the Capacitor main activity only.
main_activity = next(
    (activity for activity in application.findall("activity")
     if activity.get(A + "name", "").endswith("MainActivity")),
    None,
)
if main_activity is None:
    raise SystemExit("Could not locate the Capacitor MainActivity in AndroidManifest.xml.")

has_scheme = any(
    data.get(A + "scheme") == "deranepal"
    for intent in main_activity.findall("intent-filter")
    for data in intent.findall("data")
)
if not has_scheme:
    intent = ET.SubElement(main_activity, "intent-filter")
    for name in (
        "android.intent.action.VIEW",
        "android.intent.category.DEFAULT",
        "android.intent.category.BROWSABLE",
    ):
        tag = "action" if name.endswith("VIEW") else "category"
        child = ET.SubElement(intent, tag)
        child.set(A + "name", name)
    data = ET.SubElement(intent, "data")
    data.set(A + "scheme", "deranepal")

tree.write(manifest_path, encoding="utf-8", xml_declaration=True)

# Keep upgrades installable even though the Capacitor native project is generated in CI.
gradle_file = Path("android/app/build.gradle")
if not gradle_file.exists():
    gradle_file = Path("android/app/build.gradle.kts")
if not gradle_file.exists():
    raise SystemExit("Could not find the generated Android app Gradle file.")
gradle_text = gradle_file.read_text(encoding="utf-8")
gradle_text, version_code_count = __import__("re").subn(r"versionCode\s+\d+", "versionCode 128", gradle_text, count=1)
gradle_text, version_name_count = __import__("re").subn(r"versionName\s+['\"][^'\"]+['\"]", 'versionName "1.2.8"', gradle_text, count=1)
if version_code_count != 1 or version_name_count != 1:
    raise SystemExit("Could not set Android versionCode/versionName in the generated Gradle file.")
gradle_file.write_text(gradle_text, encoding="utf-8")

icon_path = Path("android/app/src/main/res/drawable/dera_notification.xml")
icon_path.parent.mkdir(parents=True, exist_ok=True)
icon_path.write_text(
    "\n".join((
        '<?xml version="1.0" encoding="utf-8"?>',
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
        '    android:width="24dp" android:height="24dp"',
        '    android:viewportWidth="24" android:viewportHeight="24">',
        '    <path android:fillColor="#FFFFFFFF"',
        '        android:pathData="M12,3 L2.5,11 H5 V21 H10 V15 H14 V21 H19 V11 H21.5 Z" />',
        '</vector>',
        '',
    )),
    encoding="utf-8",
)
print("Configured Android permissions, notification defaults and deranepal:// links.")
