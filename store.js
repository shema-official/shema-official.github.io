// 데이터 저장소(Firestore). common.js 다음에 불러온다. 보안 규칙은 firestore.rules 에 있다.
//   config/team                     { positions, members, pos: { 활동 멤버 이름: [포지션] } }
//   months/2026-12                  { open, events, ids: [연습 있는 일정 id] }
//   months/2026-12/responses/이름    { name, answers: { 일정 id: { attend, reason, sundayOk, roles } }, updatedAt }
//   months/2026-12/requests/일정_이름 { eventId, name, attend, ..., note, status, createdAt }
// apiKey 는 비밀 값이 아니다. 접근은 보안 규칙이 막는다.
const LOCAL = location.hostname === 'localhost';
firebase.initializeApp(LOCAL ? { projectId: 'demo-shema', apiKey: 'demo' } : {
  apiKey: 'AIzaSyD1TP5_KtgTUNfu6VNlaamoMWrZ27H7zcA',
  authDomain: 'shema-official.firebaseapp.com',
  projectId: 'shema-official',
  appId: '1:1088840099107:web:bf7ac92f3b28d41ebad896',
});
const db = firebase.firestore();
if (LOCAL) db.useEmulator('localhost', 8080);

const teamRef = db.doc('config/team');
const monthRef = m => db.doc('months/' + m);
const uid = () => crypto.randomUUID().slice(0, 8);
const activeIds = events => events.filter(e => e.off !== 'TRUE').map(e => e.id);

// 한 달 치 데이터를 구독한다. 누가 무엇을 바꾸든 show(D) 가 바로 다시 불린다. 구독은 한 번에 하나만 둔다.
let stop = () => {};
function watch(month, show, fail) {
  stop();
  const s = {}, ref = monthRef(month);
  const on = (r, k, pick) => r.onSnapshot(x => {
    s[k] = pick(x);
    if (!s.team || !s.month || !s.responses || !s.requests) return;
    const ids = new Set(s.month.events.map(e => e.id));
    show({
      ...s.team, ...s.month,
      responses: s.responses.filter(r => ids.has(r.eventId)),
      requests: s.requests.filter(r => ids.has(r.eventId)),
    });
  }, fail);
  const offs = [
    on(teamRef, 'team', x => ({ positions: x.data()?.positions || [], members: x.data()?.members || [] })),
    on(ref, 'month', x => ({ open: !!x.data()?.open, events: x.data()?.events || [] })),
    on(ref.collection('responses'), 'responses', q => q.docs.flatMap(d => {
      const { name, answers, updatedAt } = d.data();
      return Object.entries(answers).map(([eventId, a]) => ({ ...a, eventId, name, updatedAt }));
    })),
    on(ref.collection('requests'), 'requests', q => q.docs.map(d => ({ ...d.data(), id: d.id }))),
  ];
  stop = () => { offs.forEach(f => f()); stop = () => {}; };
}

// Firestore 는 오프라인이면 끝없이 기다리므로 시간을 정해 알린다.
const saved = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('서버 응답이 늦어요. 인터넷 연결을 확인하고 새로고침해서 저장됐는지 봐주세요.')), 15000))])
  .catch(e => { throw e.code === 'permission-denied' ? new Error('저장이 거부됐어요. 조사 상태나 일정이 방금 바뀌었을 수 있으니 내용을 확인하고 다시 시도해주세요.') : e; });

const now = () => new Date().toISOString();
const ANS = ['attend', 'reason', 'sundayOk', 'roles'];
const ansOf = o => Object.fromEntries(ANS.map(k => [k, o[k] || '']));

// 조사 중이면 바로 저장하고, 마감됐으면 바뀐 항목만 수정 요청으로 남긴다. answers: [{ eventId, attend, reason, sundayOk, roles }]
async function respond(D, month, name, answers, note) {
  if (D.open) {
    await saved(monthRef(month).collection('responses').doc(name).set({
      name, updatedAt: now(), answers: Object.fromEntries(answers.map(a => [a.eventId, ansOf(a)])),
    }));
    return { mode: 'saved' };
  }
  const old = id => D.responses.find(r => r.eventId === id && r.name === name);
  const changed = answers.filter(a => { const c = old(a.eventId); return !c || ANS.some(k => (c[k] || '') !== (a[k] || '')); });
  if (!changed.length) throw new Error('변경된 내용이 없습니다.');
  const lines = changed.map(a => `■ ${evName(D.events.find(e => e.id === a.eventId))}\n  기존: ${old(a.eventId) ? ansText(old(a.eventId)) : '미응답'}\n  변경: ${ansText(a)}`);
  const b = db.batch();
  changed.forEach(a => b.set(monthRef(month).collection('requests').doc(`${a.eventId}_${name}`), { ...ansOf(a), eventId: a.eventId, name, note, status: 'pending', createdAt: now() }));
  await saved(b.commit());
  // 메일은 Apps Script 가 보낸다. 실패해도 요청은 이미 저장됐다.
  if (!LOCAL) fetch(MAIL, { method: 'POST', body: JSON.stringify({ action: 'notify', month, name, lines, note }), keepalive: true }).catch(() => {});
  return { mode: 'requested', count: changed.length };
}

// 관리자 저장. 보안 규칙이 관리자 계정만 허용한다.
const admin = {
  setOpen: (month, open) => saved(monthRef(month).set({ open }, { merge: true })),

  saveEvents(month, list) {
    const events = list
      .map(e => ({ id: e.id || uid(), date: e.date, kind: e.kind || '추가', label: e.label || '', time: e.time || '', off: e.off ? 'TRUE' : 'FALSE' }))
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    if (activeIds(events).length > 10) throw new Error('연습은 한 달에 10회까지 등록할 수 있습니다.');
    return saved(monthRef(month).set({ events, ids: activeIds(events) }, { merge: true }));
  },

  // 포지션과 멤버는 한 문서라 같이 저장한다. pos 는 보안 규칙이 멤버와 역할을 확인할 때 쓴다.
  saveTeam(positions, members) {
    const valid = positions.map(p => p.name);
    const list = members.map(m => ({
      name: m.name.trim(), positions: m.positions.split(',').filter(p => valid.includes(p)).join(','),
      active: m.active, color: m.color || '', emoji: m.emoji || '',
    })).filter(m => m.name);
    if (list.some(m => m.name.includes('/'))) throw new Error('이름에는 / 를 쓸 수 없습니다.');
    if (new Set(list.map(m => m.name)).size !== list.length) throw new Error('같은 이름의 멤버가 있습니다. 이름을 구분해주세요.');
    const pos = Object.fromEntries(list.filter(m => m.active === 'TRUE').map(m => [m.name, m.positions.split(',').filter(Boolean)]));
    return saved(teamRef.set({ positions, members: list, pos }));
  },

  // 관리자가 화면에서 본 요청 그대로일 때만 처리한다. 그 사이 멤버가 새로 요청했으면 멈춘다.
  decide: (month, list, approve) => saved(db.runTransaction(async t => {
    const refs = list.map(q => monthRef(month).collection('requests').doc(q.id));
    const docs = await Promise.all(refs.map(r => t.get(r)));
    docs.forEach((d, i) => { if (d.data()?.status !== 'pending' || d.data().createdAt !== list[i].createdAt) throw new Error('요청 내용이 방금 바뀌었어요. 확인하고 다시 눌러주세요.'); });
    docs.forEach((d, i) => {
      const q = d.data();
      t.update(refs[i], { status: approve ? 'approved' : 'rejected' });
      if (approve) t.set(monthRef(month).collection('responses').doc(q.name), { name: q.name, updatedAt: now(), answers: { [q.eventId]: ansOf(q) } }, { merge: true });
    });
  })),
};
