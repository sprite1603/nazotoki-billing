/**
 * 謎解き予定（Notion）を JSON で返す中継スクリプト（Google Apps Script）
 *
 * 設定:
 *   1. プロジェクトの設定 → スクリプト プロパティ に NOTION_TOKEN を追加
 *   2. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *        次のユーザーとして実行: 自分 / アクセスできるユーザー: 全員
 *   3. 発行された URL（…/exec）を site/config.js の API_URL に設定
 */
const DATABASE_ID = '371b37adbf34809ba194d9dfd55d8f2b';

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.action === 'bill') {
      const bill = props_().getProperty('bill:' + p.id);
      if (!bill) return json_({ error: '請求が見つかりません' });
      const b = JSON.parse(bill);
      return json_({ bill: b, paid: paidFor_(b.date) });
    }
    return json_({ updated: now_(), events: fetchEvents_(), paid: getPaid_() });
  } catch (err) {
    return json_({ error: String(err && err.message || err) });
  }
}

/**
 * 書き込み（本文は JSON 文字列）
 *   { action:'saveBill', bill:{ id, date, items:[...], members:[{name,amount,url}] } }
 *   { action:'tap', id, name }                 … 請求ページで PayPay ボタンが押された
 *   { action:'setPaid', date, name, amount, on } … 請求サイトで手動チェック
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const req = JSON.parse(e.postData.contents);
    if (req.action === 'saveBill') {
      const b = req.bill;
      if (!/^[A-Za-z0-9_-]{6,40}$/.test(b.id || '')) throw new Error('bad id');
      b.saved = now_();
      props_().setProperty('bill:' + b.id, JSON.stringify(b));
      return json_({ ok: true });
    }
    if (req.action === 'tap') {
      const bill = props_().getProperty('bill:' + req.id);
      if (!bill) throw new Error('請求が見つかりません');
      const b = JSON.parse(bill);
      const m = b.members.filter(function (x) { return x.name === req.name; })[0];
      if (!m) throw new Error('メンバーが見つかりません');
      setPaid_(b.date, m.name, { amount: m.amount, at: now_(), by: 'paypay' });
      return json_({ ok: true });
    }
    if (req.action === 'setPaid') {
      setPaid_(req.date, req.name, req.on ? { amount: req.amount, at: now_(), by: 'manual' } : null);
      return json_({ ok: true });
    }
    throw new Error('unknown action');
  } catch (err) {
    return json_({ error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function props_() { return PropertiesService.getScriptProperties(); }
function getPaid_() { return JSON.parse(props_().getProperty('paid') || '{}'); }
function paidFor_(date) {
  const all = getPaid_(), r = {};
  Object.keys(all).forEach(function (k) { if (k.indexOf(date + '|') === 0) r[k.slice(date.length + 1)] = all[k]; });
  return r;
}
function setPaid_(date, name, v) {
  const all = getPaid_(), k = date + '|' + name;
  if (v) all[k] = v; else delete all[k];
  props_().setProperty('paid', JSON.stringify(all));
}

function fetchEvents_() {
  const token = PropertiesService.getScriptProperties().getProperty('NOTION_TOKEN');
  if (!token) throw new Error('NOTION_TOKEN が未設定です');

  const events = [];
  let cursor = null;
  do {
    const body = { sorts: [{ property: '日付', direction: 'ascending' }], page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const res = UrlFetchApp.fetch('https://api.notion.com/v1/databases/' + DATABASE_ID + '/query', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token, 'Notion-Version': '2022-06-28' },
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    const data = JSON.parse(res.getContentText());
    if (res.getResponseCode() !== 200) throw new Error('Notion API: ' + (data.message || res.getResponseCode()));

    data.results.forEach(function (page) {
      const p = page.properties;
      const start = p['日付'].date && p['日付'].date.start;
      events.push({
        title: p['公演名'].title.map(function (t) { return t.plain_text; }).join('').trim() || '(無題)',
        date: start ? toJstDate_(start) : null,
        amount: p['金額'].number,
        people: p['人数'].number,
        members: p['メンバー'].multi_select.map(function (m) { return m.name; }),
        received: p['受取チェック'].checkbox,
      });
    });
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return events;
}

function toJstDate_(s) {
  if (s.indexOf('T') < 0) return s;
  return Utilities.formatDate(new Date(s), 'Asia/Tokyo', 'yyyy-MM-dd');
}

function now_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm");
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
