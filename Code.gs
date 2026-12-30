// 수정 요청 메일 발송용 Apps Script. 데이터는 Firestore 에 있고(store.js), 이 스크립트는 메일만 보낸다.
// 예전 데이터가 있던 구글 시트는 백업으로 남겨 두었고, 더 이상 읽거나 쓰지 않는다.
const NOTIFY_TO = 'uu007007007@gmail.com';
const OLD = { error: '사이트가 새 버전으로 바뀌었습니다. 새로고침한 뒤 다시 시도해주세요.' };

const json_ = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

function doGet() {
  return json_(OLD); // 새로고침하지 않은 예전 화면이 부른다
}

function doPost(e) {
  try {
    const b = JSON.parse(e.postData.contents);
    if (b.action !== 'notify') return json_(OLD);
    const lines = b.lines;
    if (!/^\d{4}-\d{2}$/.test(b.month || '') || !Array.isArray(lines) || !lines.length || lines.length > 12) throw new Error('잘못된 요청입니다.');
    // 누구나 부를 수 있는 주소라서 한 시간에 20통까지만 보낸다. 요청 자체는 관리자 화면에 항상 남는다.
    const c = CacheService.getScriptCache(), k = 'mail:' + new Date().toISOString().slice(0, 13), n = Number(c.get(k) || 0);
    if (n >= 20) throw new Error('메일 한도를 넘었습니다.');
    c.put(k, String(n + 1), 3600);
    const cut = (s, len) => String(s || '').slice(0, len);
    const name = cut(b.name, 30).replace(/[\r\n]/g, ' ');
    MailApp.sendEmail(NOTIFY_TO, `[쉐마] ${name}님 ${+b.month.slice(5)}월 일정 수정 요청 (${lines.length}건)`,
      `${name}님이 ${b.month} 연습 일정 수정을 요청했습니다.\n\n${lines.map(l => cut(l, 600)).join('\n\n')}\n\n메모: ${cut(b.note, 200) || '-'}\n\n승인/반려: https://shema-official.github.io/admin.html#/${b.month}`);
    return json_({ ok: true });
  } catch (err) {
    return json_({ error: err.message });
  }
}

// 편집기에서 한 번 실행해 메일 권한을 승인하고 테스트 메일을 받는다.
function testNotify() {
  MailApp.sendEmail(NOTIFY_TO, '[쉐마] 알림 테스트', '수정 요청 알림이 이 주소로 옵니다.');
}
