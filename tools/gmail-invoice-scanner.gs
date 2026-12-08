/**
 * WorkManager — סורק חשבוניות מ-Gmail (Google Apps Script)
 *
 * רץ בתוך חשבון ה-Gmail של העסק. כל 10 דקות מחפש מיילים חדשים עם PDF/תמונה שמזכירים "חשבונית",
 * שולח רק את הקבצים המצורפים למערכת, והמערכת שומרת רק חשבונית מס / חשבונית מס-קבלה.
 * מיילים שטופלו מקבלים את התווית "WM-נסרק".
 *
 * התקנה: script.google.com → פרויקט חדש → להדביק את הקובץ → לבחור את הפונקציה setup → Run → לאשר הרשאות.
 * משיכת חודש קודם: לבחור pullNovember → Run (ממשיך לבד כל 5 דקות עד שמסיים).
 */

const CONFIG = {
  ENDPOINT: 'https://nwetajywazzpxkdknqsf.supabase.co/functions/v1/invoice-scan',
  SECRET: '__INTAKE_SECRET__',            // סוד הקליטה — לא לשתף
  LABEL: 'WM-נסרק',
  // מה נחשב "מייל של חשבונית" (חיפוש Gmail רגיל — אפשר להרחיב/לצמצם)
  KEYWORDS: '(חשבונית OR "חשבונית מס" OR invoice OR קבלה)',
  MAX_MESSAGES_PER_RUN: 25,
  MAX_ATTACHMENT_MB: 10,
};

/** הפעלה ראשונה: יוצר תווית, מגדיר שהסריקה מתחילה מהיום, ויוצר הפעלה אוטומטית כל 10 דקות. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('START_DATE')) {
    props.setProperty('START_DATE', Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyy/MM/dd'));
  }
  getLabel_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'scanInvoices').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('scanInvoices').timeBased().everyMinutes(10).create();
  scanInvoices();
}

/** הסריקה עצמה (מופעלת אוטומטית כל 10 דקות) — מיילים חדשים. */
function scanInvoices() {
  const props = PropertiesService.getScriptProperties();
  const start = props.getProperty('START_DATE') || Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyy/MM/dd');
  runQuery_('has:attachment after:' + start + ' newer_than:7d ' + CONFIG.KEYWORDS + ' -in:sent -in:drafts -in:chats', CONFIG.MAX_MESSAGES_PER_RUN);
}

/** משיכה חד-פעמית של כל החשבוניות מנובמבר 2026. רץ בהמשכים כל 5 דקות עד שמסיים, ואז עוצר לבד. */
function pullNovember() { startBackfill_('2026/11/01', '2026/12/01'); }

/** משיכה חד-פעמית לטווח תאריכים כלשהו (פורמט yyyy/MM/dd, התאריך "עד" לא כולל). */
function startBackfill_(from, to) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('BACKFILL_FROM', from);
  props.setProperty('BACKFILL_TO', to);
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'backfillStep').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('backfillStep').timeBased().everyMinutes(5).create();
  backfillStep();
}

function backfillStep() {
  const props = PropertiesService.getScriptProperties();
  const from = props.getProperty('BACKFILL_FROM'), to = props.getProperty('BACKFILL_TO');
  if (!from || !to) return stopBackfill_();
  const left = runQuery_('has:attachment after:' + from + ' before:' + to + ' ' + CONFIG.KEYWORDS + ' -in:sent -in:drafts -in:chats', 20);
  if (left === 0) {
    console.log('משיכת ' + from + ' עד ' + to + ' הסתיימה');
    stopBackfill_();
  }
}

function stopBackfill_() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('BACKFILL_FROM');
  props.deleteProperty('BACKFILL_TO');
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'backfillStep').forEach(t => ScriptApp.deleteTrigger(t));
}

/** מריץ חיפוש ושולח למערכת עד maxMessages מיילים שלא טופלו. מחזיר כמה מיילים עוד נשארו (0 = הכול טופל). */
function runQuery_(query, maxMessages) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return -1;
  const started = Date.now();
  let pending = 0;
  try {
    const props = PropertiesService.getScriptProperties();
    const done = JSON.parse(props.getProperty('DONE') || '{}'); // messageId -> timestamp
    const label = getLabel_();
    let handled = 0;
    for (let page = 0; page < 10; page++) {
      const threads = GmailApp.search(query, page * 100, 100);
      if (!threads.length) break;
      for (const thread of threads) {
        let threadOk = true;
        for (const msg of thread.getMessages()) {
          const id = msg.getId();
          if (done[id]) continue;
          // לא לחרוג מזמן הריצה (6 דקות) — מה שלא הספקנו יטופל בהרצה הבאה
          if (handled >= maxMessages || Date.now() - started > 4.5 * 60 * 1000) { pending++; threadOk = false; continue; }
          const r = sendMessage_(msg);
          if (r === 'ok') { done[id] = Date.now(); handled++; }
          else if (r === 'skip') { done[id] = Date.now(); }
          else { threadOk = false; pending++; }
        }
        if (threadOk) thread.addLabel(label);
      }
      if (threads.length < 100) break;
    }
    const cutoff = Date.now() - 60 * 24 * 3600 * 1000; // לזכור 60 יום אחורה
    Object.keys(done).forEach(k => { if (done[k] < cutoff) delete done[k]; });
    props.setProperty('DONE', JSON.stringify(done));
  } finally {
    lock.releaseLock();
  }
  return pending;
}

/** שולח מייל אחד למערכת. 'ok' / 'skip' (אין בו מסמך) / 'retry' (שגיאה — ננסה שוב). */
function sendMessage_(msg) {
  if (msg.isInTrash() || msg.isDraft()) return 'skip';
  const files = msg.getAttachments({ includeInlineImages: false, includeAttachments: true })
    .filter(a => {
      const t = (a.getContentType() || '').toLowerCase();
      const isDoc = t === 'application/pdf' || t.startsWith('image/') || /\.pdf$/i.test(a.getName());
      return isDoc && a.getSize() <= CONFIG.MAX_ATTACHMENT_MB * 1024 * 1024;
    })
    .slice(0, 10)
    .map(a => ({ name: a.getName(), mimeType: a.getContentType(), data: Utilities.base64Encode(a.getBytes()) }));
  if (!files.length) return 'skip';
  const res = UrlFetchApp.fetch(CONFIG.ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-intake-secret': CONFIG.SECRET },
    payload: JSON.stringify({ action: 'email_intake', messageId: 'gmail:' + msg.getId(), from: msg.getFrom(), subject: msg.getSubject(), attachments: files }),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code === 200) { console.log('נשלח: ' + msg.getSubject() + ' → ' + res.getContentText().slice(0, 300)); return 'ok'; }
  console.warn('שגיאה ' + code + ' עבור "' + msg.getSubject() + '": ' + res.getContentText().slice(0, 300));
  return 'retry';
}

/** עצירה: מוחק את כל ההפעלות האוטומטיות (כולל משיכה חד-פעמית שבאמצע). */
function stop() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
}

function getLabel_() {
  return GmailApp.getUserLabelByName(CONFIG.LABEL) || GmailApp.createLabel(CONFIG.LABEL);
}
