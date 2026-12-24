/**
 * Keeps Android Gradle `versionCode` and `versionName` synchronized with `frontend/package.json`.
 * Through 0.9.9 the code was major * 10000 + minor * 100 + patch.
 * From 0.9.9.1 onward reserve two more digits for hotfixes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const pkgPath = path.join(frontendRoot, 'package.json');
const gradlePath = path.join(frontendRoot, 'android', 'app', 'build.gradle');

if (!fs.existsSync(gradlePath)) {
  console.log('[sync-android-version] android/app/build.gradle not found yet; skipping.');
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const versionName = String(pkg.version || '0.2.1').trim().replace('+', '.');
if (!/^\d+\.\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(versionName)) {
  throw new Error('Invalid Android release version');
}
const [major, minor, patch, revision = 0] = versionName.split('.').map(Number);
const baseCode = major * 10000 + minor * 100 + patch;
const versionCode = baseCode < 909 || (baseCode === 909 && revision === 0)
  ? baseCode
  : baseCode * 100 + revision;

let gradle = fs.readFileSync(gradlePath, 'utf8');
gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

// Wire optional local private release signing keystore (never committed to git)
const keystorePropsPath = path.join(frontendRoot, '.android-release', 'keystore.properties');
const signingBlockMarker = '// XUELUO_RELEASE_SIGNING_CONFIG';
if (fs.existsSync(keystorePropsPath) && !gradle.includes(signingBlockMarker)) {
  const signingSnippet = `    ${signingBlockMarker}
    signingConfigs {
        release {
            def ksPropsFile = file("../../.android-release/keystore.properties")
            if (ksPropsFile.exists()) {
                def ksProps = new Properties()
                ksPropsFile.withInputStream { ksProps.load(it) }
                storeFile file("../../.android-release/" + ksProps.getProperty("storeFile"))
                storePassword ksProps.getProperty("storePassword")
                keyAlias ksProps.getProperty("keyAlias")
                keyPassword ksProps.getProperty("keyPassword")
            }
        }
    }
    buildTypes {`;
  gradle = gradle.replace(/^\s*buildTypes\s*\{/m, signingSnippet);
  gradle = gradle.replace(
    /(release\s*\{\s*\r?\n)(\s*minifyEnabled)/,
    '$1            signingConfig signingConfigs.release\n$2'
  );
  console.log('[sync-android-version] Wired local release keystore signing into android/app/build.gradle');
}

fs.writeFileSync(gradlePath, gradle, 'utf8');
console.log(`[sync-android-version] Synced Android build.gradle -> versionName="${versionName}", versionCode=${versionCode}`);

// Ensure AndroidManifest.xml keeps portrait lock & adjustResize even after clean `cap add android`
const manifestPath = path.join(frontendRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  if (manifest.includes('android:windowSoftInputMode=')) {
    manifest = manifest.replace(/android:windowSoftInputMode="[^"]*"/, 'android:windowSoftInputMode="adjustResize"');
  } else {
    manifest = manifest.replace(
      /(android:name="\.MainActivity"[^>]*?)(\s*>)/,
      '$1\n            android:windowSoftInputMode="adjustResize"$2'
    );
  }
  if (manifest.includes('android:screenOrientation=')) {
    manifest = manifest.replace(/android:screenOrientation="[^"]*"/, 'android:screenOrientation="portrait"');
  } else {
    manifest = manifest.replace(
      /(android:name="\.MainActivity"[^>]*?)(\s*>)/,
      '$1\n            android:screenOrientation="portrait"$2'
    );
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('[sync-android-version] Verified AndroidManifest.xml -> portrait + adjustResize');
}
