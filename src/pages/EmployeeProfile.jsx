import React, { useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { ArrowRight, Pencil, X, Check, KeyRound, Camera, Loader2 } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { supabase } from '../lib/supabase'
import { Avatar, ShiftTypeBadge, StatusBadge, CardSection, Table, Modal, AlertModal, PhotoLightbox } from '../components/ui'
import { EMP_TYPE_LABELS } from '../data/mockData'
import { calcShiftPay, fmtMoney, fmtHours, eligibleForPremium, getPayRules, fmtDateDay } from '../utils/helpers'
import { LANGS } from '../i18n'

const RESET_PW_URL = 'https://nwetajywazzpxkdknqsf.supabase.co/functions/v1/admin-reset-password'

export default function EmployeeProfile() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { employees, managers, shifts, bonuses, updateEmployee, currentUser, logActivity, can, isSuperAdmin, setAvatar } = useApp()
  const [photoBusy, setPhotoBusy] = useState(false)
  const [viewPhoto, setViewPhoto] = useState(null)

  const mgr = managers.find(e => e.id === id)
  const emp = employees.find(e => e.id === id) || mgr
  const [editModal, setEditModal] = useState(false)
  const [form, setForm] = useState(null)
  const [alert, setAlert] = useState(null)
  const [resetConfirm, setResetConfirm] = useState(false)
  const [resetting, setResetting] = useState(false)

  if (!emp) return <div className="p-6 text-gray-400">עובד לא נמצא</div>

  const empShifts = shifts.filter(s => s.employee_email === emp.email)
  const empBonuses = bonuses.filter(b => b.employee_email === emp.email)
  const totalHours = empShifts.reduce((a, s) => a + s.total_hours, 0)
  const totalPay = emp.employee_type === 'global'
    ? emp.monthly_salary
    : empShifts.reduce((a, s) => a + calcShiftPay(s, emp), 0)
  const totalBonus = empBonuses.reduce((a, b) => a + b.amount, 0)

  function openEdit() {
    setForm({ ...emp, weekend_rate: emp.weekend_rate ?? '', night_rate: emp.night_rate ?? '' })
    setEditModal(true)
  }

  function set(k, v) { setForm(p => ({ ...p, [k]: v })) }

  function handleSave() {
    updateEmployee(emp.id, { ...form, weekend_rate: form.employee_type === 'hourly' && Number(form.weekend_rate) > 0 ? Number(form.weekend_rate) : null, night_rate: form.employee_type === 'hourly' && Number(form.night_rate) > 0 ? Number(form.night_rate) : null })
    setEditModal(false)
    setAlert({ title: 'עובד עודכן', message: 'פרטי העובד עודכנו בהצלחה' })
  }

  async function handleResetPassword() {
    setResetConfirm(false)
    setResetting(true)
    try {
      const { data: s } = await supabase.auth.getSession()
      const token = s?.session?.access_token
      if (!token) throw new Error('יש להתחבר מחדש למערכת')
      const res = await fetch(RESET_PW_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ employeeId: emp.id }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `שגיאה ${res.status}`)
      await logActivity?.(currentUser?.id, currentUser?.name, currentUser?.email, 'איפוס סיסמה', `אופסה הסיסמה של ${emp.full_name}`)
      setAlert({
        title: 'הסיסמה אופסה',
        message: body.whatsapp?.sent
          ? `הסיסמה הישנה בוטלה ונשלח לעובד בוואטסאפ קישור להגדרת סיסמה חדשה (תקף לשעה)`
          : `הסיסמה הישנה בוטלה ונשלח מייל ל-${emp.email} עם קישור להגדרת סיסמה חדשה${emp.phone ? ' (שליחת הוואטסאפ נכשלה)' : ''}`,
      })
    } catch (e) {
      setAlert({ title: 'שגיאה', message: e.message || 'איפוס הסיסמה נכשל' })
    }
    setResetting(false)
  }

  const infoRows = [
    ['סוג העסקה', EMP_TYPE_LABELS[emp.employee_type]],
    ['שכר', emp.employee_type === 'hourly' ? `₪${emp.hourly_rate}/שעה` : `₪${Number(emp.monthly_salary || 0).toLocaleString()}/חודש`],
    ...(emp.employee_type === 'hourly' ? [['שכר סופ״ש וחגים', Number(emp.weekend_rate) > 0 ? `₪${emp.weekend_rate}/שעה (קבוע)` : 'כמו שכר רגיל'], ['שכר לילה (00:00–08:00)', Number(emp.night_rate) > 0 ? `₪${emp.night_rate}/שעה (קבוע)` : 'לפי הכלל הרגיל']] : []),
    ['תוספת לילה/סופ״ש/חג', emp.employee_type === 'global' ? '—' : eligibleForPremium(emp) ? `₪${getPayRules().premium} לשעה (שכר מתחת ל-₪${getPayRules().threshold})` : `אין (שכר ₪${getPayRules().threshold} ומעלה)`],
  ]

  return (
    <div className="p-4 md:p-6">
      <button className="btn mb-4" onClick={() => navigate('/employees')}>
        <ArrowRight size={15} />חזרה לעובדים
      </button>

      {/* Header */}
      <div className="card p-4 md:p-6 mb-4 flex flex-wrap items-center gap-3 md:gap-5">
        <div className="flex flex-col items-center gap-1">
          <Avatar id={emp.id} name={emp.full_name} size="xl" onZoom={setViewPhoto} />
          {((!mgr && can('employees')) || isSuperAdmin) && (
            <div className="flex items-center gap-2 text-xs">
              <label className={`text-brand-700 hover:underline cursor-pointer inline-flex items-center gap-1 ${photoBusy ? 'opacity-50 pointer-events-none' : ''}`}>
                {photoBusy ? <Loader2 size={12} className="animate-spin" /> : <Camera size={12} />}{emp.avatar_path ? 'החלף' : 'הוסף תמונה'}
                <input type="file" accept="image/*" className="hidden" onChange={async e => {
                  const f = e.target.files?.[0]; e.target.value = ''
                  if (!f) return
                  setPhotoBusy(true)
                  try { await setAvatar(emp.id, f) } catch (err) { setAlert({ title: 'שגיאה', message: err.message }) }
                  setPhotoBusy(false)
                }} />
              </label>
              {emp.avatar_path && !photoBusy && <button className="text-red-600 hover:underline" onClick={async () => {
                setPhotoBusy(true)
                try { await setAvatar(emp.id, null) } catch (err) { setAlert({ title: 'שגיאה', message: err.message }) }
                setPhotoBusy(false)
              }}>הסר</button>}
            </div>
          )}
        </div>
        <PhotoLightbox url={viewPhoto} name={emp.full_name} onClose={() => setViewPhoto(null)} />
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-medium">{emp.full_name}</h2>
          <p className="text-sm text-gray-400 mt-1 break-words">{emp.email} · {emp.phone} · {emp.address}</p>
          {(emp.contact_name || emp.contact_phone) && (
            <p className="text-sm text-gray-500 mt-1 break-words">איש קשר נוסף: <b className="text-gray-700">{emp.contact_name || '—'}</b>
              {emp.contact_phone && <> · <a className="text-brand-700 hover:underline" href={`tel:${emp.contact_phone.replace(/[^\d+]/g, '')}`} dir="ltr">{emp.contact_phone}</a></>}</p>
          )}
          <div className="mt-2"><StatusBadge status={emp.status} /></div>
        </div>
        {mgr && (
          <span className="badge badge-warning">מנהל{isSuperAdmin ? ' · עריכה במסך מנהלים' : ''}</span>
        )}
        {mgr && isSuperAdmin && (
          <button className="btn" onClick={() => navigate('/managers')}><Pencil size={14} />למסך מנהלים</button>
        )}
        {!mgr && can('employees') && <div className="flex gap-2 w-full md:w-auto">
          <button className="btn flex-1 md:flex-none justify-center" onClick={() => setResetConfirm(true)} disabled={resetting}>
            <KeyRound size={14} />{resetting ? 'מאפס...' : 'איפוס סיסמה'}
          </button>
          <button className="btn btn-primary flex-1 md:flex-none justify-center" onClick={openEdit}>
            <Pencil size={14} />עריכה
          </button>
        </div>}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
        <CardSection title="פרטי העסקה">
          <table className="w-full">
            {infoRows.map(([k, v]) => (
              <tr key={k} className="border-b border-gray-50 last:border-0">
                <td className="table-td text-gray-500 text-xs">{k}</td>
                <td className="table-td text-sm font-medium text-left">{v}</td>
              </tr>
            ))}
          </table>
        </CardSection>

        <CardSection title="סטטיסטיקות חודשיות">
          <table className="w-full">
            {[['שעות', fmtHours(totalHours)], ['שכר גולמי', fmtMoney(totalPay)], ['בונוסים', fmtMoney(totalBonus)], ['סה"כ', fmtMoney(totalPay + totalBonus)]].map(([k, v]) => (
              <tr key={k} className="border-b border-gray-50 last:border-0">
                <td className="table-td text-gray-500 text-xs">{k}</td>
                <td className="table-td text-sm font-semibold text-left">{v}</td>
              </tr>
            ))}
          </table>
        </CardSection>
      </div>

      <CardSection title="משמרות אחרונות">
        <Table headers={['תאריך', 'שעות', 'סוג', 'סטטוס', 'הערות']}>
          {empShifts.slice(0, 8).map(s => (
            <tr key={s.id} className="hover:bg-gray-50">
              <td className="table-td text-sm tabular-nums whitespace-nowrap">{fmtDateDay(s.date)}</td>
              <td className="table-td text-sm tabular-nums">{fmtHours(s.total_hours)}</td>
              <td className="table-td"><ShiftTypeBadge type={s.shift_type} /></td>
              <td className="table-td"><StatusBadge status={s.status} shift /></td>
              <td className="table-td text-gray-400 text-sm">{s.notes || '—'}</td>
            </tr>
          ))}
        </Table>
      </CardSection>

      {/* Edit Modal */}
      {form && (
        <Modal
          open={editModal}
          onClose={() => setEditModal(false)}
          title={`עריכת עובד — ${emp.full_name}`}
          footer={<>
            <button className="btn" onClick={() => setEditModal(false)}><X size={14} />ביטול</button>
            <button className="btn btn-primary" onClick={handleSave}><Check size={14} />שמור שינויים</button>
          </>}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-h-[60vh] overflow-y-auto">
            {/* Personal */}
            <div className="sm:col-span-2">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">פרטים אישיים</p>
            </div>
            <div>
              <label className="form-label">שם מלא</label>
              <input className="form-control" value={form.full_name} onChange={e => set('full_name', e.target.value)} />
            </div>
            <div>
              <label className="form-label">אימייל</label>
              <input className="form-control" value={form.email} onChange={e => set('email', e.target.value)} />
            </div>
            <div>
              <label className="form-label">טלפון</label>
              <input className="form-control" value={form.phone} onChange={e => set('phone', e.target.value)} />
            </div>
            <div>
              <label className="form-label">כתובת</label>
              <input className="form-control" value={form.address} onChange={e => set('address', e.target.value)} />
            </div>
            {form.role !== 'admin' && (
              <div>
                <label className="form-label">שפת המערכת לעובד</label>
                <select className="form-control" value={form.language || 'he'} onChange={e => set('language', e.target.value)}>
                  {LANGS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </div>
            )}
            <div>
              <label className="form-label">איש קשר נוסף — שם</label>
              <input className="form-control" value={form.contact_name || ''} onChange={e => set('contact_name', e.target.value)} placeholder="לדוגמה: אמא / בן זוג" />
            </div>
            <div>
              <label className="form-label">איש קשר נוסף — טלפון</label>
              <input className="form-control" type="tel" value={form.contact_phone || ''} onChange={e => set('contact_phone', e.target.value)} placeholder="050-0000000" />
            </div>
            <div>
              <label className="form-label">סטטוס</label>
              <select className="form-control" value={form.status} onChange={e => set('status', e.target.value)}>
                <option value="active">פעיל</option>
                <option value="inactive">לא פעיל</option>
              </select>
            </div>

            {/* Employment */}
            <div className="sm:col-span-2 mt-2">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">פרטי העסקה</p>
            </div>
            <div>
              <label className="form-label">סוג העסקה</label>
              <select className="form-control" value={form.employee_type} onChange={e => set('employee_type', e.target.value)}>
                <option value="hourly">שעתי</option>
                <option value="global">גלובלי</option>
              </select>
            </div>
            {form.employee_type === 'hourly' ? (
              <div>
                <label className="form-label">שכר שעתי (₪)</label>
                <input type="number" className="form-control" value={form.hourly_rate} onChange={e => set('hourly_rate', +e.target.value)} />
              </div>
            ) : null}
            {form.employee_type === 'hourly' ? (
              <div>
                <label className="form-label">שכר סופ״ש וחגים (₪ לשעה)</label>
                <input type="number" min="0" className="form-control" value={form.weekend_rate} onChange={e => set('weekend_rate', e.target.value)} placeholder="ריק = שכר רגיל" />
                <p className="text-[11px] text-gray-400 mt-1">תעריף קבוע משישי 16:00 עד שבת 16:00, ובחגים מ-16:00 בערב החג עד 16:00 בחג</p>
              </div>
            ) : null}
            {form.employee_type === 'hourly' ? (
              <div>
                <label className="form-label">שכר לילה (₪ לשעה)</label>
                <input type="number" min="0" className="form-control" value={form.night_rate} onChange={e => set('night_rate', e.target.value)} placeholder="ריק = לפי הכלל הרגיל" />
                <p className="text-[11px] text-gray-400 mt-1">תעריף קבוע ל-00:00–08:00 (מחוץ לסופ״ש/חג)</p>
              </div>
            ) : (
              <div>
                <label className="form-label">שכר חודשי (₪)</label>
                <input type="number" className="form-control" value={form.monthly_salary} onChange={e => set('monthly_salary', +e.target.value)} />
              </div>
            )}

          </div>
        </Modal>
      )}

      {/* Reset Password Confirm */}
      <Modal
        open={resetConfirm}
        onClose={() => setResetConfirm(false)}
        title="איפוס סיסמה"
        footer={<>
          <button className="btn" onClick={() => setResetConfirm(false)}>ביטול</button>
          <button className="btn btn-danger" onClick={handleResetPassword}><KeyRound size={14} />איפוס ושליחת מייל</button>
        </>}
      >
        <p className="text-sm text-gray-600">
          הסיסמה הנוכחית של <b>{emp.full_name}</b> תבוטל מיידית, וישלח מייל לכתובת <b dir="ltr">{emp.email}</b> עם קישור להגדרת סיסמה חדשה. לא ניתן לבטל פעולה זו.
        </p>
      </Modal>

      <AlertModal open={!!alert} onClose={() => setAlert(null)} title={alert?.title} message={alert?.message} />
    </div>
  )
}
