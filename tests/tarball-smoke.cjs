const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const {createServer} = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: wait} = require('node:timers/promises');
require('ts-node/register/transpile-only');
const {BondSimulatorServer, SIM_BASIC_FAN_ID, SIM_ON_OFF_LIGHT_FAN_ID} = require('../tools/bond-simulator/server.ts');

const hostPackage = path.resolve(__dirname,'../node_modules/homebridge');
const kept = [SIM_BASIC_FAN_ID, SIM_ON_OFF_LIGHT_FAN_ID];
const expected = 3;

async function port() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const number = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return number;
}

async function install(root, spec) {
  execFileSync('npm', ['install','--prefix',root,'--no-audit','--no-fund','--ignore-scripts',spec], {timeout:180000,stdio:'pipe'});
  await fs.symlink(hostPackage, path.join(root,'node_modules/homebridge'), 'dir');
  const probe = path.join(root,'node_modules/homebridge-bond-fixture');
  await fs.mkdir(probe);
  await fs.writeFile(path.join(probe,'package.json'), JSON.stringify({name:'homebridge-bond-fixture',version:'1.0.0',
    main:'probe.cjs',keywords:['homebridge-plugin'],engines:{homebridge:'2.4.0'}}));
  await fs.copyFile(path.join(__dirname,'tarball-probe.cjs'),path.join(probe,'probe.cjs'));
}

async function boot(root, storage, hapPort, simulator, label) {
  // Legacy UDP discovery requires a plain host. Forward its HTTP requests to the
  // loopback simulator with a process-local proxy, leaving UDP on loopback too.
  const proxy = 'http://127.0.0.1:' + simulator.address().port;
  const resultFile = path.join(storage,'live.json');
  await fs.rm(resultFile,{force:true});
  const child = spawn(process.execPath, [path.join(hostPackage,'bin/homebridge.js'),'-U',storage,'-P',path.join(root,'node_modules'),
    '--strict-plugin-resolution','-I','-Q','-T','-D'], {stdio:['ignore','pipe','pipe'],
    env:{...process.env,HTTP_PROXY:proxy,http_proxy:proxy,NO_PROXY:'',no_proxy:''}});
  let log = '';
  child.stdout.on('data',chunk=>{log+=chunk.toString();});
  child.stderr.on('data',chunk=>{log+=chunk.toString();});
  const exit = once(child,'exit');
  try {
    const end = Date.now() + 40000;
    while (Date.now() < end && child.exitCode === null) {
      const response = await fetch('http://127.0.0.1:'+hapPort+'/accessories').catch(()=>undefined);
      if (response?.ok && log.includes('Registered '+expected+' Bond Matter endpoints')) {
        const live = await fs.readFile(resultFile,'utf8').then(JSON.parse).catch(()=>undefined);
        const {accessories} = await response.json();
        if (live && accessories.length === kept.length + 1) {
          const ids = accessories.flatMap(a=>a.services.flatMap(s=>s.characteristics.map(c=>[a.aid,s.iid,s.type,c.iid,c.type].join('/'))));
          return {ids:ids.sort(),live};
        }
      }
      await wait(150);
    }
    const errors = log.split('\n').filter(line=>/failed|error|Registered .* Bond Matter|not found/i.test(line));
    throw Error(label+' failed. '+errors.slice(-12).join('\n'));
  } finally {
    child.kill('SIGTERM');
    const timeout = setTimeout(()=>child.kill('SIGKILL'),8000);
    await exit;
    clearTimeout(timeout);
  }
}

async function snapshot(storage) {
  const bridge='F2D07C001357';
  const dir=path.join(storage,'matter',bridge);
  const rows=JSON.parse(await fs.readFile(path.join(dir,'accessories.json'),'utf8'));
  assert.equal(rows.length,expected);
  const records={};
  for(const row of rows) {
    const prefix=path.join(dir,bridge,'root.parts.homebridge-aggregator.parts.'+row.uuid);
    const number=await fs.readFile(prefix+'.__number__','utf8');
    records[row.serialNumber]={uuid:row.uuid,number,identity:row.clusters.matterDeskPluginMetadata?.state?.identity ?? null};
  }
  return records;
}

async function main() {
  const archive=await fs.realpath(process.argv[2]);
  const stage=await fs.mkdtemp(path.join(os.tmpdir(),'bond-pack-'));
  const simulator=new BondSimulatorServer();
  const server=await simulator.listen(0);
  try {
    const legacy=path.join(stage,'previous'),candidate=path.join(stage,'candidate'),storage=path.join(stage,'state');
    await install(legacy,'@linanw/homebridge-bond@3.3.2-beta.3');
    await install(candidate,archive);
    const base='http://127.0.0.1:'+server.address().port;
    const inventory=await (await fetch(base+'/v2/devices',{headers:{'BOND-Token':simulator.token}})).json();
    const hapPort=await port();
    const config={bridge:{name:'Bond Fixture',username:'F2:D0:7C:00:13:57',pin:'357-11-247',port:hapPort,bind:['lo'],
      matter:{enabled:true,port:await port()}},platforms:[{platform:'Bond',name:'Fixture',
        bonds:[{ip_address:'127.0.0.42',token:simulator.token,hide_device_ids:Object.keys(inventory).filter(id=>!kept.includes(id))}]}]};
    await fs.mkdir(storage);
    await fs.writeFile(path.join(storage,'config.json'),JSON.stringify(config));
    const before=await boot(legacy,storage,hapPort,server,'installed release');
    const cache=await snapshot(storage);
    for(const label of ['upgrade','restart']) {
      const current=await boot(candidate,storage,hapPort,server,label);
      const retained=new Set(current.ids);
      for(const id of before.ids) assert.ok(retained.has(id),label+' changed an existing HomeKit identifier: '+id);
      assert.deepEqual(await snapshot(storage),cache,label+' changed a Matter endpoint number, identity or UUID');
      assert.deepEqual(current.live,before.live,label+' changed a live bridged identity or source metadata identity');
    }
    console.log('Real Homebridge 2.4 preserved HAP AIDs/IIDs, three Matter UUIDs, endpoint numbers, bridged unique IDs and metadata across upgrade and restart.');
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await fs.rm(stage,{recursive:true,force:true});
  }
}
main().catch(error=>{ console.error(error.message);process.exitCode=1; });
