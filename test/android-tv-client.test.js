import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AndroidTVClient, KEY_MAPPING } from '../src/remote/android-tv-client.js';

/**
 * Build a client with a fake live session, recording the keys it sends.
 *
 * @returns {Object} The client and the list of sent keys.
 */
function createConnectedClient() {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' });
  const sent = [];
  client.remote = {};
  client.isConnected = true;
  client.sendKey = async (key) => {
    sent.push(key);
  };
  return { client, sent };
}

test('AndroidTVClient - isPaired should reflect the stored certificates', () => {
  assert.equal(new AndroidTVClient({ tv_ip: '192.168.1.50' }).isPaired(), false);
  assert.equal(
    new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' }).isPaired(),
    true,
  );
});

test('AndroidTVClient - connect should refuse an unpaired TV', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  await assert.rejects(() => client.connect(), /not paired/);
});

test('AndroidTVClient - submitPin should refuse a PIN without an open session', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  await assert.rejects(() => client.submitPin('123456'), /No pairing session/);
});

test('AndroidTVClient - commands should be refused when disconnected', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  await assert.rejects(() => client.sendKey('home'), /not connected/);
  await assert.rejects(() => client.sendApp('https://www.netflix.com'), /not connected/);
});

test('AndroidTVClient - sendKey should reject an unknown key', async () => {
  const { client } = createConnectedClient();
  client.sendKey = AndroidTVClient.prototype.sendKey.bind(client);
  client.remote = { sendKey: async () => 'sent' };
  await assert.rejects(() => client.sendKey('does_not_exist'), /Unknown key code/);
});

test('AndroidTVClient - sendKey should map every documented key to a numeric code', () => {
  Object.entries(KEY_MAPPING).forEach(([name, code]) => {
    assert.equal(typeof code, 'number', `key ${name} has no numeric code`);
  });
});

test('AndroidTVClient - setPower should not toggle a TV already in the requested state', async () => {
  const { client, sent } = createConnectedClient();

  client.powered = true;
  await client.setPower(true);
  assert.deepEqual(sent, [], 'KEYCODE_POWER is a toggle: it must not be sent when already on');

  await client.setPower(false);
  assert.deepEqual(sent, ['power']);
});

test('AndroidTVClient - setPower should send the key when the state is unknown', async () => {
  const { client, sent } = createConnectedClient();
  await client.setPower(true);
  assert.deepEqual(sent, ['power']);
});

test('AndroidTVClient - setMute should not toggle a TV already in the requested state', async () => {
  const { client, sent } = createConnectedClient();

  client.muted = true;
  await client.setMute(true);
  assert.deepEqual(sent, []);

  await client.setMute(false);
  assert.deepEqual(sent, ['mute']);
});

test('AndroidTVClient - setVolumeLevel should step towards the target on the TV scale', async () => {
  const { client, sent } = createConnectedClient();

  // The TV reports a 0-50 scale and currently sits at 20.
  client.volumeMax = 50;
  client.volume = 20;

  // 50% of 50 is 25: five steps up.
  await client.setVolumeLevel(50);
  assert.deepEqual(sent, ['volume_up', 'volume_up', 'volume_up', 'volume_up', 'volume_up']);
});

test('AndroidTVClient - setVolumeLevel should do nothing when already at the target', async () => {
  const { client, sent } = createConnectedClient();
  client.volumeMax = 50;
  client.volume = 25;
  await client.setVolumeLevel(50);
  assert.deepEqual(sent, []);
});

test('AndroidTVClient - setVolumeLevel should fall back to one step without feedback', async () => {
  const { client, sent } = createConnectedClient();
  await client.setVolumeLevel(80);
  assert.deepEqual(sent, ['volume_up']);
});

test('AndroidTVClient - setChannel should type the digits of the number, in order', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' });
  const codes = [];
  client.isConnected = true;
  client.remote = { sendKey: (code) => codes.push(code) };

  await client.setChannel(105);
  // KEYCODE_1, KEYCODE_0, KEYCODE_5 (android.view.KeyEvent: KEYCODE_0 is 7).
  assert.deepEqual(codes, [8, 7, 12]);

  codes.length = 0;
  await client.setChannel('0');
  assert.deepEqual(codes, [7]);
});

test('AndroidTVClient - setChannel should refuse what is not a channel number', async () => {
  const { client, sent } = createConnectedClient();
  for (const value of [-1, 1.5, 10000, Number.NaN, 'abc', '']) {
    await assert.rejects(() => client.setChannel(value), /Invalid channel number/);
  }
  assert.deepEqual(sent, []);
});

test('AndroidTVClient - setChannel should be refused when disconnected', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  await assert.rejects(() => client.setChannel(2), /not connected/);
});

test('AndroidTVClient - disconnect should be safe without any session', () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  client.disconnect();
  assert.equal(client.remote, null);
  assert.equal(client.isConnected, false);
});

test('AndroidTVClient - disconnect should stop the reconnection loop of the library', () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  const removed = [];
  let destroyed = false;

  const socket = {
    removeAllListeners: (event) => removed.push(event),
    destroy: () => {
      destroyed = true;
    },
  };
  client.remote = {
    remoteManager: { client: socket, removeAllListeners: () => {} },
    removeAllListeners: () => {},
  };
  client.isConnected = true;

  client.disconnect();

  // The library restarts itself from its own socket 'close' handler: dropping
  // that listener before destroying the socket is what actually stops it.
  assert.ok(removed.includes('close'));
  assert.ok(destroyed);
  assert.equal(client.remote, null);
  assert.equal(client.isConnected, false);
});

test('AndroidTVClient - disconnect should neutralize the pending restart of the library', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  let restarted = false;
  const manager = {
    start: async () => {
      restarted = true;
    },
    client: null,
    removeAllListeners: () => {},
  };
  client.remote = { remoteManager: manager, removeAllListeners: () => {} };

  client.disconnect();

  // The 'close' handler of the library waits a second before calling start()
  // again: dropping the socket listeners cannot cancel that pending call, so
  // start() itself must have become a no-op.
  await manager.start();
  assert.equal(restarted, false);
});

/**
 * Build a fake AndroidRemote whose connection always fails, mimicking the
 * library: its own start() swallows the manager failure and resolves.
 *
 * @returns {Object} The fake AndroidRemote instance.
 */
function createUnreachableRemote() {
  const manager = {
    on: () => {},
    removeAllListeners: () => {},
    client: null,
    start: async () => {
      const err = new Error('connect EHOSTUNREACH 192.168.1.50:6466');
      err.code = 'EHOSTUNREACH';
      throw err;
    },
  };
  return {
    remoteManager: manager,
    pairingManager: null,
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
    start: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return manager.start().catch(() => {});
    },
  };
}

test('AndroidTVClient - connect should fail fast on an unreachable TV', async () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' });
  client._createRemote = () => createUnreachableRemote();

  // The library swallows connection errors and retries every second: without
  // the interception of manager.start(), this would hang until the timeout.
  await assert.rejects(() => client.connect(), /unreachable/);
  assert.equal(client.remote, null, 'a failed attempt must not leave a session behind');
  assert.equal(client.isConnected, false);
});

test('AndroidTVClient - a lost connection must close the session and report disconnected', () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' });
  const events = [];
  client.on('disconnected', () => events.push('disconnected'));

  const socket = new EventEmitter();
  socket.destroy = () => {};
  const manager = { client: socket, on: () => {}, removeAllListeners: () => {}, start: async () => {} };
  client.remote = { remoteManager: manager, removeAllListeners: () => {} };
  client.isConnected = true;

  client._guardRemoteManager();
  socket.emit('close');

  // The library would now retry every second forever: the session must be
  // closed for good, reconnections belong to the client manager.
  assert.equal(client.isConnected, false);
  assert.equal(client.remote, null);
  assert.deepEqual(events, ['disconnected']);
});

test('AndroidTVClient - an unreachable TV must be reported as switched off, once', () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' });
  const reported = [];
  client.on('power', (powered) => reported.push(powered));

  client._markUnreachable();
  client._markUnreachable(); // every failed retry calls it again: no state spam

  assert.equal(client.powered, false);
  assert.deepEqual(reported, [false]);
});

test('AndroidTVClient - a session opening without a power report means the TV is awake', async () => {
  const client = new AndroidTVClient({
    tv_ip: '192.168.1.50',
    certificate_key: 'K',
    certificate_cert: 'C',
    power_report_grace_ms: 20,
  });
  const reported = [];
  client.on('power', (powered) => reported.push(powered));
  client.powered = false; // marked off while it was unreachable

  const remote = client._createRemote({ cert: { key: 'K', cert: 'C' } });
  client.remote = remote;
  remote.emit('ready');

  // The session invalidates the stale "off": the TV answered the connection.
  assert.equal(client.powered, null);

  // Mi Box case: no remoteStart report ever comes — the grace delay expires.
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(client.powered, true);
  assert.deepEqual(reported, [true]);
  client.disconnect();
});

test('AndroidTVClient - a TV reporting standby during the grace delay wins over the heuristic', () => {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50', certificate_key: 'K', certificate_cert: 'C' });
  const reported = [];
  client.on('power', (powered) => reported.push(powered));

  const remote = client._createRemote({ cert: { key: 'K', cert: 'C' } });
  client.remote = remote;
  remote.emit('ready');
  // Network standby: the TV accepts the session and says it is off.
  remote.emit('powered', false);

  assert.equal(client.powered, false);
  assert.deepEqual(reported, [false]);
  client.disconnect();
  assert.equal(client.powerGraceTimer, null, 'the grace timer must not outlive the session');
});

/**
 * Build a client with a fake pairing session, recording the submitted code.
 *
 * @param {boolean} accepted What the library reports for the code checksum.
 * @returns {Object} The client and a getter for the code it sent.
 */
function createPairingClient(accepted) {
  const client = new AndroidTVClient({ tv_ip: '192.168.1.50' });
  const state = { sent: undefined };
  client.remote = {
    pairingManager: { removeAllListeners: () => {} },
    remoteManager: null,
    sendCode: (code) => {
      state.sent = code;
      return accepted;
    },
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  };
  return { client, state };
}

test('AndroidTVClient - submitPin should fail fast on a code the TV rejects', async () => {
  const { client } = createPairingClient(false);

  // The library validates the checksum locally and drops the socket: waiting
  // for an event that will never come would cost the user the full timeout.
  await assert.rejects(() => client.submitPin('B4B0C7'), /rejected this PIN code/);
  assert.equal(client.remote, null, 'the dead session must be dropped');
});

test('AndroidTVClient - submitPin should normalize the typed PIN', async () => {
  const { client, state } = createPairingClient(false);

  await assert.rejects(() => client.submitPin(' b4-b0 c7 '));
  assert.equal(state.sent, 'B4B0C7');
});

test('AndroidTVClient - submitPin should reject an obviously truncated PIN', async () => {
  const { client, state } = createPairingClient(false);

  await assert.rejects(() => client.submitPin('B4'), /too short/);
  assert.equal(state.sent, undefined);
});

/**
 * Build a client with a fake live session whose remote manager can report
 * protocol errors, the way a TV refuses an app launch.
 *
 * @returns {Object} The client and its fake remote manager.
 */
function createAppLaunchClient() {
  const client = new AndroidTVClient({
    tv_ip: '192.168.1.50',
    certificate_key: 'K',
    certificate_cert: 'C',
    app_launch_verdict_ms: 30,
  });
  const manager = new EventEmitter();
  client.remote = {
    remoteManager: manager,
    sendAppLink: () => {},
  };
  client.isConnected = true;
  return { client, manager };
}

test('AndroidTVClient - sendApp should surface the refusal of the TV (app not installed)', async () => {
  const { client, manager } = createAppLaunchClient();

  // The Spotify case: the TV has no app able to open the link, reports a
  // remoteError echoing it (and then drops the connection).
  setImmediate(() =>
    manager.emit('error', {
      error: { value: true, message: { remoteAppLinkLaunchRequest: { appLink: 'spotify://' } } },
    }),
  );

  await assert.rejects(() => client.sendApp('spotify://'), /refused to open "spotify:\/\/"/);
  assert.equal(manager.listenerCount('error'), 0, 'the verdict listener must not leak');
});

test('AndroidTVClient - sendApp should succeed when the TV reports nothing', async () => {
  const { client, manager } = createAppLaunchClient();
  await client.sendApp('https://www.netflix.com/title');
  assert.equal(manager.listenerCount('error'), 0, 'the verdict listener must not leak');
});

test('AndroidTVClient - sendApp should ignore a protocol error about another message', async () => {
  const { client, manager } = createAppLaunchClient();
  setImmediate(() =>
    manager.emit('error', {
      error: { value: true, message: { remoteKeyInject: { keyCode: 26 } } },
    }),
  );
  await client.sendApp('https://www.netflix.com/title');
});
