// Bell + browser notifications. Polls /notifications; "read" and "already popped up"
// state lives in localStorage so each event notifies once per browser.
(function () {
  const POLL_MS = 60 * 1000;
  const bell = document.querySelector('#notif-bell');
  const badge = document.querySelector('#notif-badge');
  const panel = document.querySelector('#notif-panel');
  const list = document.querySelector('#notif-list');

  const load = (name) => new Set(JSON.parse(localStorage.getItem(name) || '[]'));
  const save = (name, set) => localStorage.setItem(name, JSON.stringify([...set]));

  let events = [];

  function formatLeft(iso) {
    const mins = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000));
    const h = Math.floor(mins / 60);
    return h > 0 ? `${h} h ${mins % 60} m` : `${mins} m`;
  }

  function message(e) {
    return e.type === 'starting'
      ? `Algab ~${formatLeft(e.at)} pärast · Alghind ${e.price}`
      : `Lõpeb ${formatLeft(e.at)} pärast`;
  }

  function render() {
    const read = load('notifRead');
    const unread = events.filter((e) => !read.has(e.key)).length;
    badge.textContent = unread;
    badge.classList.toggle('hidden', unread === 0);

    list.replaceChildren();
    if (events.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'px-3 py-4 text-sm text-slate-400 text-center';
      empty.textContent = 'Teavitusi pole';
      list.appendChild(empty);
      return;
    }
    for (const e of events) {
      const a = document.createElement('a');
      a.href = `/auction/${e.id}`;
      a.className = 'block px-3 py-2.5 hover:bg-slate-50 border-b border-slate-100 last:border-0';
      const title = document.createElement('div');
      title.className = 'text-sm text-slate-800 line-clamp-2';
      title.textContent = e.title;
      const sub = document.createElement('div');
      sub.className = `text-xs font-semibold mt-0.5 ${e.type === 'ending' ? 'text-red-600' : 'text-blue-600'}`;
      sub.textContent = message(e);
      a.append(title, sub);
      list.appendChild(a);
    }
  }

  function popup(newEvents) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    for (const e of newEvents) {
      const n = new Notification(e.type === 'ending' ? 'Oksjon lõpeb varsti' : 'Oksjon algab varsti', {
        body: `${e.title}\n${message(e)}`,
        tag: e.key,
      });
      n.onclick = () => { window.focus(); window.location.href = `/auction/${e.id}`; };
    }
  }

  async function poll() {
    try {
      const res = await fetch('/notifications');
      if (!res.ok) return;
      events = await res.json();
    } catch {
      return;
    }

    const notified = load('notifNotified');
    popup(events.filter((e) => !notified.has(e.key)));
    // only if popups could actually show; otherwise they'd be lost once permission is granted
    if ('Notification' in window && Notification.permission === 'granted') {
      save('notifNotified', new Set(events.map((e) => e.key)));
    }
    // drop stale keys so storage doesn't grow forever
    const keys = new Set(events.map((e) => e.key));
    save('notifRead', new Set([...load('notifRead')].filter((k) => keys.has(k))));
    render();
  }

  bell.addEventListener('click', () => {
    const opening = panel.classList.contains('hidden');
    panel.classList.toggle('hidden');
    if (opening) {
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().then(poll);
      }
      render();
      save('notifRead', new Set(events.map((e) => e.key)));
      // keep the badge until the panel is closed so the user sees what was new
    } else {
      render();
    }
  });

  document.addEventListener('click', (e) => {
    if (!panel.classList.contains('hidden') && !panel.contains(e.target) && !bell.contains(e.target)) {
      panel.classList.add('hidden');
    }
  });

  poll();
  setInterval(poll, POLL_MS);
})();
