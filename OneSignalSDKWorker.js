/* OneSignal's default service worker path (v16 registers
 * /OneSignalSDKWorker.js?appId=...&sdkVersion=...).
 * Instead of a separate worker, it reuses our PWA worker sw.js — which
 * already imports OneSignalSDK.sw.js — so ONE worker handles BOTH the
 * offline shell and push notifications, no matter who registers it. */
importScripts('/sw.js');
