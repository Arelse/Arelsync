import fs from 'node:fs'

const base = 'android/app/src/main'
const pkgDir = `${base}/java/com/arelsync/app`

fs.copyFileSync('native/OriginalMediaPlugin.java', `${pkgDir}/OriginalMediaPlugin.java`)

const mainPath = `${pkgDir}/MainActivity.java`
let main = fs.readFileSync(mainPath, 'utf8')
main = main.replace(/(public class MainActivity extends BridgeActivity \{)/,
  '$1\n  @Override public void onCreate(android.os.Bundle b) { registerPlugin(OriginalMediaPlugin.class); super.onCreate(b); }')
if (!main.includes('registerPlugin(OriginalMediaPlugin.class)')) throw new Error('MainActivity patch failed')
fs.writeFileSync(mainPath, main)

const manPath = `${base}/AndroidManifest.xml`
let man = fs.readFileSync(manPath, 'utf8')
man = man.replace('<application', `<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
    <uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
    <application`)
man = man.replace('</activity>', '<intent-filter><action android:name="android.intent.action.VIEW" /><category android:name="android.intent.category.DEFAULT" /><category android:name="android.intent.category.BROWSABLE" /><data android:mimeType="image/*" /></intent-filter></activity>')
fs.writeFileSync(manPath, man)
console.log('Android patched')
