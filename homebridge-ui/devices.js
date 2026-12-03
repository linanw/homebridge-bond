const { createHash } = require('crypto');
const { join } = require('path');
const { ip, mac, readJson } = require('./storage');
const alias = 'Bond';
const packages = ['@linanw/homebridge-bond', 'homebridge-bond'];

function recordPath(storage, host) {
  const key = createHash('sha256').update(host).digest('hex');
  return join(storage, 'bond-device-info', key + '.json');
}

async function project(configs, cache, storage) {
  const rows = [];
  const used = new Set();
  for (const block of configs) {
    for (const bond of block.bonds || []) {
      if (typeof bond.ip_address !== 'string') continue;
      const record = await readJson(recordPath(storage, bond.ip_address), {});
      const bondId = typeof record.id === 'string' ? record.id : '';
      const address = ip(record.ip) || ip(bond.ip_address);
      const hardware = mac(record.mac);
      const devices = new Set([...(record.deviceIds || []), ...(bond.hide_device_ids || [])].filter(id => typeof id === 'string' && id));
      for (const accessory of cache) {
        const device = accessory.context?.device;
        if (bondId && device?.bondId === bondId && device.id) devices.add(device.id);
      }
      if (!devices.size) rows.push(['Bond bridge', bondId, bondId, address, hardware]);
      for (const id of devices) {
        const accessory = bondId && cache.find(a => a.context?.device?.id === id && a.context.device.bondId === bondId);
        if (accessory) used.add(accessory);
        rows.push([accessory?.displayName || 'Bond device', id, bondId, address, hardware]);
      }
    }
  }
  for (const a of cache) {
    if (used.has(a) || !a.context?.device?.id) continue;
    const { id, bondId } = a.context.device;
    rows.push([a.displayName, id, bondId || '', '', '']);
  }
  return rows;
}
module.exports = { alias, packages, project, recordPath };
