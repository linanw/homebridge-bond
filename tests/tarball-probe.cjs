// Read-only Homebridge plugin installed beside each archive in tarball-smoke.cjs.
const fs = require('node:fs/promises');
const path = require('node:path');
const {setTimeout: wait} = require('node:timers/promises');
module.exports = api => api.on('didFinishLaunching', async () => {
  const live = {};
  const serials = ['SIMBOND00000100000101-fan','SIMBOND00000100000109-fan','SIMBOND00000100000109-light'];
  for (const serial of serials) {
    const id = api.matter.uuid.generate(serial);
    const primary = serial.endsWith('-fan');
    for (let i=0;i<280;i++) {
      const info=await api.matter.getAccessoryState(id,'bridgedDeviceBasicInformation');
      const metadata=await api.matter.getAccessoryState(id,'matterDeskPluginMetadata');
      const state=await api.matter.getAccessoryState(id,primary?'fanControl':'onOff');
      if (info?.uniqueId && (primary ? metadata?.state?.identity === serial.slice(0,-4) && state?.percentCurrent === 0 :
        state?.onOff === false)) {
        live[serial]={id,uniqueId:info.uniqueId,identity:metadata?.state?.identity ?? null};
        break;
      }
      await wait(100);
    }
  }
  if(Object.keys(live).length === serials.length) {
    await fs.writeFile(path.join(api.user.storagePath(),'live.json'),JSON.stringify(live));
  }
});
