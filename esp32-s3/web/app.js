// Capture / transmit adaptation of the iUART browser console (GPL-3.0).
// Each input has its own binary buffer. TX requires an explicit form submission.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAX_BYTES = 1024 * 1024;
  let txPending = false;
  let selected = 0, token = '', boot = '', states = [], status, busy = false, timer;
  const fresh = () => ({seq: 0, generation: '', chunks: [], length: 0, start: 0, events: [], eventBytes: 0});
  const notice = text => { $('notice').textContent = text; };
  async function request(path, options = {}) {
    const r = await fetch(path, {...options, cache: 'no-store', signal: AbortSignal.timeout(5000)});
    if (!r.ok) throw new Error(await r.text());
    return r;
  }
  const post = (path, body) => request(path, {method: 'POST', headers: {'X-Token': token}, body});
  function link(online) {
    $('link').classList.toggle('on', online); $('link').classList.toggle('off', !online);
    $('link').querySelector('span').textContent = online ? 'online' : 'offline · retrying';
  }
  function renderStatus(st) {
    if (boot && st.boot !== boot) { states = []; notice('Board restarted. Capture buffers reset.'); }
    boot = st.boot; token = st.token; status = st;
    st.ports.forEach((_, i) => { states[i] ||= fresh(); });
    $('board').textContent = st.board;
    $('ip').textContent = st.ip;
    $('pin-guide').disabled = !st.ports.length;
    $('rssi').textContent = st.mode === 'ap' ? 'setup hotspot' : `${st.rssi} dBm`;
    $('uptime').textContent = `up ${Math.floor(st.uptime / 60)}m`;
    $('network-summary').textContent = st.mode === 'ap' ? '· connect to your network' : `· ${st.ssid}`;
    if (!$('ssid').value && st.configured_ssid) $('ssid').value = st.configured_ssid;
    if (!document.querySelector('#baud option[value="' + st.baud + '"]')) {
      $('baud').add(new Option(String(st.baud), String(st.baud)));
    }
    $('baud').value = String(st.baud);
    const box = $('uarts');
    if (!box.childElementCount) {
      st.ports.forEach((p, i) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = p.name === "COM" ? "USB COM" : `${p.name} · GPIO${p.rx}`; b.setAttribute('role', 'tab');
        b.addEventListener('click', () => { selected = i; render(); });
        box.appendChild(b);
      });
      $('wifi-panel').open = st.mode === 'ap';
    }
    if (st.mode === 'sta') {
      $('wifi-message').textContent = `Connected to ${st.ssid}. On that network open http://${st.ip} or http://uart-sniffer.local. Restart closes the setup hotspot.`;
    }
    render(); link(true);
  }
  const pins = $('pins');
  pins.querySelector('figure').innerHTML = `<svg viewBox="0 0 404 196" role="img" aria-labelledby="wire-title">
      <title id="wire-title"></title>
      <rect x="8" y="12" width="156" height="180" rx="9" fill="#194e48"/>
      <path d="M20 27h132M20 174h132" stroke="#ceac69" stroke-width="6" stroke-dasharray="6 8"/>
      <rect x="19" y="44" width="43" height="95" rx="4" fill="#c9dad4"/>
      <path d="M25 67V52h6v11h6V52h6v11h6V52h6" fill="none" stroke="#38635a" stroke-width="3"/>
      <text x="40" y="104" text-anchor="middle" fill="#183c36">S3</text>
      <text x="20" y="161" fill="white">ESP32-S3</text>
      <rect x="244" y="36" width="152" height="134" rx="9" fill="#283442"/>
      <text id="wire-peer" x="252" y="60" fill="white"></text>
      <path d="M164 81h80m-80 31h80m-80 31h80" fill="none" stroke="var(--muted)" stroke-width="2"/>
      <path d="m188 76-8 5 8 5m31 21 8 5-8 5" fill="none" stroke="var(--text)" stroke-width="3"/>
      <g fill="white">
        <text x="150" y="86" text-anchor="end" id="wire-rx"></text>
        <text x="150" y="117" text-anchor="end" id="wire-tx"></text>
        <text x="150" y="148" text-anchor="end">GND</text>
        <text x="252" y="86">TX</text><text x="252" y="117">RX</text><text x="252" y="148">GND</text>
      </g>
    </svg>`;

  function showWiring(index) {
    const port = status.ports[index];
    const usb = port.name === 'COM';
    const peer = usb ? 'USB bridge' : 'Target UART';
    $('wire-peer').textContent = peer;
    $('wire-rx').textContent = 'RX IO' + port.rx;
    $('wire-tx').textContent = 'TX IO' + port.tx;
    $('wire-title').textContent = `${port.name}: ESP32 RX GPIO ${port.rx} receives from ${peer} TX. ESP32 TX GPIO ${port.tx} sends to ${peer} RX. Shared ground.`;
    $('wire-note').textContent = usb
      ? 'Use the COM USB port. Its onboard bridge carries RX and TX to the host over the cable.'
      : `For capture, connect target TX to GPIO ${port.rx} and share GND. To send, connect GPIO ${port.tx} to target RX. Use 3.3 V UART logic.`;
    pins.querySelectorAll('nav button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
  }
  $('pin-guide').onclick = () => {
    const nav = pins.querySelector('nav');
    nav.replaceChildren();
    status.ports.forEach((port, i) => {
      const button = document.createElement('button');
      button.className = 'pill';
      button.textContent = port.name === 'COM' ? 'USB COM' : 'Channel ' + port.name;
      button.onclick = () => showWiring(i);
      nav.append(button);
    });
    showWiring(selected);
    pins.showModal();
  };
  function addEvent(state, direction, bytes, offset = 0, outcome = '') {
    const event = {direction, bytes, offset, outcome, time: new Date().toLocaleTimeString()};
    state.events.push(event); state.eventBytes += bytes.length;
    while (state.events.length > 512 || (state.eventBytes > 8192 && state.events.length > 1)) {
      state.eventBytes -= state.events.shift().bytes.length;
    }
    return event;
  }
  function textView(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; ++i) {
      const b = bytes[i];
      if (b === 13 && bytes[i + 1] === 10) continue;
      out += b === 10 ? '\n' : b === 9 ? '\t' : b >= 32 && b < 127 ? String.fromCharCode(b) : '\\x' + b.toString(16).padStart(2, '0');
    }
    return out;
  }
  function hexView(bytes, offset) {
    const lines = [];
    for (let i = 0; i < bytes.length; i += 16) {
      const row = bytes.subarray(i, i + 16);
      lines.push((offset + i).toString(16).padStart(8, '0') + '  ' + Array.from(row, b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47) + '  ' + Array.from(row, b => b >= 32 && b < 127 ? String.fromCharCode(b) : '.').join(''));
    }
    return lines.join('\n');
  }
  function render() {
    if (!status || !states[selected]) return;
    const state = states[selected], p = status.ports[selected];
    $('uarts').querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-selected', String(i === selected)));
    // When autoscroll is off, freeze the displayed text; capture and downloads continue.
    if ($('autoscroll').checked || $('screen').dataset.selected !== String(selected) || $('screen').dataset.view !== $('view').value) {
      const fragment = document.createDocumentFragment();
      for (const event of state.events) {
        const row = document.createElement('span');
        row.className = event.direction === 'TX' ? 'traffic-tx' : 'traffic-rx';
        const label = document.createElement('span'); label.className = 'traffic-label';
        label.textContent = `[${event.time} ${event.direction} ${p.name}${event.outcome ? ' · ' + event.outcome : ''}] `;
        row.appendChild(label);
        const data = $('view').value === 'hex' ? '\n' + hexView(event.bytes, event.offset) : textView(event.bytes);
        row.appendChild(document.createTextNode(data + (data.endsWith('\n') ? '' : '\n')));
        fragment.appendChild(row);
      }
      $('transcript').replaceChildren(fragment);
      $('screen').dataset.selected = String(selected); $('screen').dataset.view = $('view').value;
      if ($('autoscroll').checked) $('screen').scrollTop = $('screen').scrollHeight;
    }
    $('tx-destination').textContent = p.name === 'COM' ? 'To USB COM host' : `To ${p.name} · TX GPIO${p.tx}`;
    $('capture-note').textContent = p.name === 'COM' ? 'RX and TX through the COM USB cable · 8N1' : `RX GPIO${p.rx} · TX GPIO${p.tx} → target RX · 8N1 · connect only one TX driver per signal`;
    $('counts').textContent = `RX ${p.bytes.toLocaleString()} · TX ${(p.tx_bytes || 0).toLocaleString()} bytes · ${p.overflows} overruns · ${p.errors} errors`;
    $('retained').textContent = `${state.length.toLocaleString()} bytes retained for ${p.name}`;
  }
  function store(state, bytes) {
    if (!bytes.length) return;
    state.chunks.push(bytes); state.length += bytes.length;
    while (state.length > MAX_BYTES) {
      const excess = state.length - MAX_BYTES, first = state.chunks[0];
      if (first.length <= excess) { state.chunks.shift(); state.length -= first.length; state.start += first.length; }
      else { state.chunks[0] = first.slice(excess); state.length -= excess; state.start += excess; }
    }
  }
  async function refreshStatus() {
    renderStatus(await (await request('/api/status')).json());
  }
  let lastStatus = 0;
  async function poll() {
    if (busy) return;
    busy = true;
    let more = false;
    try {
      if (!status || Date.now() - lastStatus > 3000) { await refreshStatus(); lastStatus = Date.now(); }
      for (let i = 0; i < states.length; ++i) {
        // Fair, bounded draining of all inputs; catch up faster than the idle interval.
        const state = states[i];
        const r = await request(`/api/logs?port=${i}&since=${state.seq}&generation=${encodeURIComponent(state.generation)}`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const seq = Number(r.headers.get('X-Seq'));
        const generation = r.headers.get('X-Generation');
        if (!Number.isSafeInteger(seq) || seq < bytes.length || !generation) throw new Error('Invalid capture response');
        if (r.headers.get('X-Reset') === '1' && state.generation) {
          state.chunks = []; state.length = 0; state.events = []; state.eventBytes = 0;
          notice(`Input ${status.ports[i].name}: capture reset or older bytes overwritten. Download now contains the latest contiguous capture.`);
        }
        state.generation = generation; state.seq = seq;
        store(state, bytes);
        if (bytes.length) addEvent(state, 'RX', bytes, seq - bytes.length);
        more ||= r.headers.get('X-More') === '1';
      }
      render(); link(true);
    } catch (error) {
      link(false); notice(`Cannot reach the board: ${error.message}. Reconnecting automatically.`);
    } finally {
      busy = false;
      timer = setTimeout(poll, more ? 0 : 100);
    }
  }
  function outboundBytes() {
    const input = $('tx-data').innerText;
    if ($('tx-mode').value === 'hex') {
      const hex = input.replace(/\s/g, '');
      if (!hex || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) throw new Error('Use complete hex bytes, for example: 00 FF 0D 0A.');
      if (hex.length > 1024) throw new Error('Maximum 512 bytes per send.');
      return Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
    }
    const eol = {none: '', lf: '\n', crlf: '\r\n', cr: '\r'}[$('tx-eol').value];
    const bytes = new TextEncoder().encode(input + eol);
    if (!bytes.length || bytes.length > 512) throw new Error('Send 1–512 bytes, including the line ending.');
    return bytes;
  }
  $('tx-mode').addEventListener('change', () => {
    const hex = $('tx-mode').value === 'hex';
    $('tx-eol').disabled = hex;
    $('tx-data').dataset.placeholder = hex ? 'Hex bytes, e.g. 00 FF 0D 0A · Enter sends' : 'Type here · Enter sends · Shift+Enter adds a line';
  });
  $('screen').addEventListener('click', e => {
    // Keep history selectable; clicking blank terminal space returns to its prompt.
    if (e.target === $('screen') && !window.getSelection().toString()) $('tx-data').focus();
  });
  $('tx-data').addEventListener('input', () => {
    if ($('tx-data').innerText.length > 4096) {
      $('tx-data').textContent = $('tx-data').innerText.slice(0, 4096);
      $('tx-result').textContent = 'Input limited to 4096 characters; send limit is 512 bytes.';
    }
  });
  $('tx-data').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('tx-form').requestSubmit(); }
  });
  $('tx-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (txPending || !status) return;
    let bytes;
    try { bytes = outboundBytes(); }
    catch (error) { $('tx-result').textContent = error.message; return; }
    const draft = $('tx-data').innerText;
    const port = selected, name = status.ports[port].name;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const entry = addEvent(states[port], 'TX', bytes, 0, 'pending');
    render();
    txPending = true; $('tx-send').disabled = true;
    try {
      const result = await (await post(`/api/send?port=${port}`, new URLSearchParams({hex}))).json();
      if (result.queued !== bytes.length || result.port !== port) throw new Error('Unexpected send response');
      entry.outcome = 'queued';
      if ($('tx-data').innerText === draft) $('tx-data').textContent = '';
      if (document.activeElement === $('tx-send')) $('tx-data').focus();
      $('tx-result').textContent = `${bytes.length} bytes queued to ${name}. This confirms local queuing, not receipt by the target.`;
      lastStatus = 0; render();
    } catch (error) {
      entry.outcome = 'unconfirmed'; render();
      $('tx-result').textContent = `Send not confirmed: ${error.message} No automatic retry; check the target before resending.`;
    } finally { txPending = false; $('tx-send').disabled = false; }
  });
  $('view').addEventListener('change', render);
  $('autoscroll').addEventListener('change', render);
  $('baud').addEventListener('change', async () => {
    try {
      await post(`/api/baud?value=${encodeURIComponent($('baud').value)}`);
      lastStatus = 0;
      notice('Baud saved for all inputs. Capture buffers reset; bytes during the change may be lost.');
    } catch (e) { notice(e.message); }
  });
  $('clear').addEventListener('click', async () => {
    try { await post(`/api/clear?port=${selected}`); lastStatus = 0; }
    catch (e) { notice(e.message); }
  });
  $('download').addEventListener('click', () => {
    const state = states[selected]; if (!state) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(state.chunks, {type: 'application/octet-stream'}));
    a.download = `uart-${status.ports[selected].name}-${new Date().toISOString().replace(/[:.]/g, '-')}.bin`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('wifi-form').addEventListener('submit', async e => {
    e.preventDefault();
    const password = $('password').value;
    if (password && password.length < 8) { $('wifi-message').textContent = 'Wi-Fi password must have at least 8 characters.'; return; }
    const button = e.submitter; button.disabled = true;
    try {
      const body = new URLSearchParams({ssid: $('ssid').value, password});
      $('wifi-message').textContent = await (await post('/api/wifi', body)).text();
      $('password').value = ''; lastStatus = 0;
    } catch (e) { $('wifi-message').textContent = e.message; }
    finally { button.disabled = false; }
  });
  $('restart').addEventListener('click', async () => {
    try { $('wifi-message').textContent = await (await post('/api/restart')).text(); }
    catch (e) { $('wifi-message').textContent = e.message; }
  });
  notice('Capturing all inputs continuously. RX and TX share this console (browser arrival order). Raw download keeps received bytes only, up to 1 MiB per input.');
  poll();
})();
