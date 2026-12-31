// Electron as a stand-in for the phone's WebView, for scripts/phone-screens.ts only: one window
// 390 x 844 (a phone in portrait; the script also makes it 360 and 412 wide) on the phone build,
// with its own fresh storage. Web security is off only so the page may call the local fake Google
// server (on the phone, Android makes those calls).
const { app, BrowserWindow } = require('electron');
const { join } = require('node:path');

app.setPath('userData', process.env.PHONE_USERDATA);
// a phone draws its scroll bars over the page; Linux and Windows would take 15 px of the width
app.commandLine.appendSwitch('hide-scrollbars');
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 390,
    height: 844,
    useContentSize: true,
    webPreferences: { preload: join(__dirname, 'phone-window-preload.cjs'), webSecurity: false, partition: 'persist:phone', sandbox: false },
  });
  win.loadURL(process.env.PHONE_URL);
});
app.on('window-all-closed', () => app.quit());
