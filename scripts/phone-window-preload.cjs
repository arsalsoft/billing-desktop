// The made-up pass for the screenshot build, where a shop APK would carry the real one.
const { contextBridge } = require('electron');
if (process.env.PHONE_PASS) contextBridge.exposeInMainWorld('__PHONE_PASS__', process.env.PHONE_PASS);
