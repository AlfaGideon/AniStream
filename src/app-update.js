import { Capacitor, registerPlugin } from '@capacitor/core';

const OWNER='AlfaGideon';
const REPO='AniStream';
// The CI workflow publishes every build as a GitHub Release and keeps the
// manifest inside that release as the `latest.json` asset, so updates no
// longer depend on a branch name or on an APK committed into git.
const MANIFEST_URL=`https://github.com/${OWNER}/${REPO}/releases/latest/download/latest.json`;
const NativeUpdater=registerPlugin('AppUpdater');
// `import.meta.env` is injected by Vite; tests run in plain Node where it is absent.
const env=import.meta.env||{};
export const APP_VERSION=env.VITE_APP_VERSION_NAME||'0.1.0-dev';
export const APP_BUILD=Number(env.VITE_APP_VERSION_CODE||1);

const RELEASES_API=`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
async function fetchManifest() {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),8000);
  try {
    const direct=await fetch(`${MANIFEST_URL}?t=${Date.now()}`,{cache:'no-store',headers:{Accept:'application/json'},signal:controller.signal});
    if(direct.ok)return direct.json();
    const release=await fetch(RELEASES_API,{cache:'no-store',headers:{Accept:'application/vnd.github+json'},signal:controller.signal});
    if(!release.ok)throw new Error(`GitHub вернул ${release.status}. Если репозиторий стал приватным, приложению понадобится авторизация GitHub.`);
    const data=await release.json();
    const asset=(data.assets||[]).find(item=>item.name==='latest.json');
    if(!asset?.browser_download_url)throw new Error('У последнего релиза нет latest.json.');
    const manifest=await fetch(`${asset.browser_download_url}?t=${Date.now()}`,{cache:'no-store',headers:{Accept:'application/json'},signal:controller.signal});
    if(!manifest.ok)throw new Error(`Не удалось загрузить манифест обновления (${manifest.status}).`);
    return manifest.json();
  } finally { clearTimeout(timer); }
}

export async function checkForUpdate() {
  const latest=await fetchManifest();
  if(!Number.isInteger(Number(latest.versionCode))||!latest.apkUrl||!latest.sha256)throw new Error('Некорректный манифест обновления GitHub.');
  return {currentVersion:APP_VERSION,currentBuild:APP_BUILD,latestVersion:latest.versionName,latestBuild:Number(latest.versionCode),apkUrl:latest.apkUrl,sha256:latest.sha256,signedWithPersistentKey:latest.signedWithPersistentKey===true,available:Number(latest.versionCode)>APP_BUILD};
}

const TRUSTED_APK_HOSTS=[/^https:\/\/github\.com\/AlfaGideon\/AniStream\/releases\/download\//i,/^https:\/\/raw\.githubusercontent\.com\/AlfaGideon\/AniStream\//i,/^https:\/\/objects\.githubusercontent\.com\//i];
export const isTrustedApkUrl=value=>TRUSTED_APK_HOSTS.some(pattern=>pattern.test(String(value||'')));

export async function installUpdate({apkUrl,sha256}) {
  if(!isTrustedApkUrl(apkUrl))throw new Error('APK должен загружаться с официальной страницы релизов AniStream на GitHub.');
  if(!Capacitor.isNativePlatform()){
    window.open(apkUrl,'_blank','noopener,noreferrer');
    return {openedInBrowser:true};
  }
  return NativeUpdater.downloadAndInstall({url:apkUrl,sha256});
}
