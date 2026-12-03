const assert = require('node:assert/strict');
const {fork} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('Homebridge settings serve only this plugin’s source IDs and typed network addresses', {timeout: 10000}, async t => {
  const root = path.join(__dirname, '..');
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'hb-device-info-'));
  t.after(() => fs.rm(storage, {recursive: true, force: true}));
  const secret = 'private-value-never-returned';
  const username = '02:00:00:00:00:21';
  const {alias, packages} = require(path.join(root, 'homebridge-ui/devices.js'));
  const accessory = (displayName, device) => ({plugin: packages[0], platform: alias, displayName, context: {device}});
  const write = (file, value) => fs.writeFile(file, JSON.stringify(value));
  const block = {bonds: [{ip_address: '192.0.2.3', token: secret, hide_device_ids: ['hidden-3']}]};
  const cached = [accessory('Fan', {id: 'fan-1', bondId: 'AB12', properties: {secret}}),
    accessory('Second fan', {id: 'fan-1', bondId: 'OTHER'})];
  const {recordPath} = require(path.join(root, 'homebridge-ui/devices.js'));
  const file = recordPath(storage, block.bonds[0].ip_address);
  await fs.mkdir(path.dirname(file));
  await write(file, {id: 'AB12', ip: '192.0.2.3', mac: 'AABBCCDDEEFF', bssid: secret, deviceIds: ['fan-1']});
  const expected = [
    ['Fan', 'fan-1', 'AB12', '192.0.2.3', 'AA:BB:CC:DD:EE:FF'],
    ['Bond device', 'hidden-3', 'AB12', '192.0.2.3', 'AA:BB:CC:DD:EE:FF'],
    ['Second fan', 'fan-1', 'OTHER', '', ''],
  ];
  const config = {platform: alias, _bridge: {username}, ...block};
  await write(path.join(storage, 'config.json'), {platforms: [config]});
  await fs.mkdir(path.join(storage, 'accessories'));
  await write(path.join(storage, 'accessories', 'cachedAccessories.020000000021'), [
    ...cached, {plugin: 'unrelated', platform: alias, displayName: secret, context: {device: {id: secret, mac: secret}}},
  ]);
  await write(path.join(storage, 'accessories', 'cachedAccessories'), [accessory(secret, {id: secret, mac: secret})]);
  const child = fork(path.join(root, 'homebridge-ui/server.js'), [], {
    env: {...process.env, HOMEBRIDGE_STORAGE_PATH: storage, HOMEBRIDGE_CONFIG_PATH: path.join(storage, 'config.json')},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  t.after(() => child.kill());
  const [ready] = await once(child, 'message');
  assert.equal(ready.action, 'ready');
  const response = once(child, 'message');
  child.send({action: 'request', path: '/device-identifiers', requestId: 1, body: {path: '/unrelated'}});
  const [result] = await response;
  assert.equal(result.payload.success, true);
  assert.ok(!JSON.stringify(result.payload.data).includes(secret));
  assert.deepEqual(result.payload.data, expected);
});

test('Bond discovery retains only station IP/MAC and device IDs from an authenticated station read', async t => {
  const http = require('node:http');
  const {Bond} = require('../dist/interface/Bond.js');
  const {recordPath} = require('../homebridge-ui/devices');
  const secret = 'fixture-token';
  let station = {ip: '192.0.2.34', mac: 'aabbccddeeff', bssid: '111111111111', ssid: secret};
  let requests = 0;
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/v2/sys/wifi/sta');
    assert.equal(req.method, 'GET');
    assert.equal(req.headers['bond-token'], secret);
    requests++;
    res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(station));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const host = '127.0.0.1:' + server.address().port;
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'bond-station-'));
  t.after(() => fs.rm(storage, {recursive: true, force: true}));
  const bond = new Bond({log: {debug() {}}}, {ip_address: host, token: secret});
  bond.version = {bondid: 'AB12'};
  bond.deviceListLoaded = true;
  bond.deviceIds = ['002'];
  await bond.recordInventory(storage);
  const read = async () => JSON.parse(await fs.readFile(recordPath(storage, host)));
  assert.deepEqual(await read(), {id: 'AB12', ip: '192.0.2.34', mac: station.mac, deviceIds: ['002']});
  station = {ip: '192.0.2.34', mac: null, bssid: '111111111111'};
  await bond.recordInventory(storage);
  assert.equal((await read()).mac, '');
  assert.equal(requests, 2);
});
