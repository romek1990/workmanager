import React, { useMemo, useState } from 'react'
import { Contact, Search, Phone, MessageCircle, Mail, Download, UserRound } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { PageHeader, Avatar, PhotoLightbox } from '../components/ui'
import { t, useLang } from '../i18n'

const digits = s => String(s || '').replace(/\D/g, '')
const waLink = phone => {
  let d = digits(phone)
  if (!d) return null
  if (d.startsWith('0')) d = '972' + d.slice(1)
  else if (!d.startsWith('972')) d = '972' + d
  return `https://wa.me/${d}`
}
const telLink = phone => (digits(phone) ? `tel:${String(phone).replace(/[^\d+]/g, '')}` : null)

// Contacts: every employee and manager in the system — name, phone (call / WhatsApp), email and extra contact
export default function Contacts() {
  const { employees, managers = [], currentUser, directory = [] } = useApp()
  const isAdmin = currentUser?.role === 'admin'
  useLang()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all') // all | employees | managers
  const [showInactive, setShowInactive] = useState(false)
  const [viewing, setViewing] = useState(null) // { url, name }

  const people = useMemo(() => {
    // employees see the shared directory (active staff: name, phone, photo)
    if (!isAdmin) return [...directory].sort((a, b) => (a.full_name || '').localeCompare(b.full_name || '', 'he'))
    const map = new Map()
    for (const e of employees) map.set(e.id, { ...e, isManager: false })
    for (const m of managers) map.set(m.id, { ...m, isManager: true })
    if (currentUser?.role === 'admin' && !map.has(currentUser.id)) map.set(currentUser.id, { ...currentUser, isManager: true })
    return [...map.values()].sort((a, b) => (a.full_name || '').localeCompare(b.full_name || '', 'he'))
  }, [employees, managers, currentUser, directory, isAdmin])

  const counts = {
    all: people.filter(p => showInactive || p.status !== 'inactive').length,
    employees: people.filter(p => !p.isManager && (showInactive || p.status !== 'inactive')).length,
    managers: people.filter(p => p.isManager && (showInactive || p.status !== 'inactive')).length,
  }

  const list = people.filter(p => {
    if (!showInactive && p.status === 'inactive') return false
    if (kind === 'employees' && p.isManager) return false
    if (kind === 'managers' && !p.isManager) return false
    if (!search.trim()) return true
    const q = search.trim().toLowerCase()
    return [p.full_name, p.phone, p.email, p.contact_name, p.contact_phone].some(v => String(v || '').toLowerCase().includes(q)) ||
      (digits(q) && [p.phone, p.contact_phone].some(v => digits(v).includes(digits(q))))
  })

  function exportCsv() {
    const rows = [['שם', 'תפקיד', 'טלפון', 'אימייל', 'איש קשר נוסף', 'טלפון איש קשר', 'סטטוס'],
      ...list.map(p => [p.full_name, p.isManager ? 'מנהל' : 'עובד', p.phone || '', p.email || '', p.contact_name || '', p.contact_phone || '', p.status === 'inactive' ? 'לא פעיל' : 'פעיל'])]
    const csv = '﻿' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = 'אנשי קשר.csv'; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }

  const Tab = ({ id, label }) => (
    <button onClick={() => setKind(id)}
      className={`px-3.5 py-1.5 rounded-xl text-sm font-semibold transition-colors ${kind === id ? 'bg-ink-900 text-white' : 'hover:bg-white/70'}`}>
      {label} <span className="opacity-60 text-xs">({counts[id]})</span>
    </button>
  )

  return (
    <div className="p-4 md:px-10 md:py-8">
      <PhotoLightbox url={viewing?.url} name={viewing?.name} onClose={() => setViewing(null)} />
      <PageHeader icon={Contact} title={t("אנשי קשר")} subtitle={t("כל העובדים והמנהלים — לחיצה על הטלפון מחייגת, על הוואטסאפ פותחת שיחה")}>
        {isAdmin && <button className="btn" onClick={exportCsv} disabled={!list.length}><Download size={15} />ייצוא לאקסל</button>}
      </PageHeader>

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="flex items-center gap-1 glass rounded-2xl p-1">
          <Tab id="all" label={t("הכול")} /><Tab id="employees" label={t("עובדים")} /><Tab id="managers" label={t("מנהלים")} />
        </div>
        <div className="relative flex-1 min-w-[220px]">
          <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input className="form-control !pr-9" placeholder={t("חיפוש לפי שם או טלפון...")} value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {isAdmin && <label className="flex items-center gap-2 text-sm cursor-pointer select-none" style={{ color: 'var(--text-dim)' }}>
          <input type="checkbox" className="w-4 h-4 accent-emerald-600" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} />
          הצג גם לא פעילים
        </label>}
      </div>

      {list.length === 0 ? (
        <div className="card p-10 text-center text-sm" style={{ color: 'var(--text-dim)' }}>{t('לא נמצאו אנשי קשר')}</div>
      ) : (
        <div className="card overflow-hidden divide-y divide-black/5">
          {list.map(p => {
            const tel = telLink(p.phone), wa = waLink(p.phone)
            return (
              <div key={p.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 ${p.status === 'inactive' ? 'opacity-55' : ''}`}>
                <div className="flex items-center gap-3 min-w-[200px] flex-1">
                  <Avatar id={p.id} name={p.full_name} size="lg" onZoom={url => setViewing({ url, name: p.full_name })} />
                  <div className="min-w-0">
                    <p className="font-semibold text-sm flex items-center gap-1.5 flex-wrap">
                      {p.full_name}
                      <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${p.isManager ? 'bg-amber-100 text-amber-800' : 'bg-brand-500/10 text-brand-700'}`}>{p.isManager ? t('מנהל') : t('עובד')}</span>
                      {p.status === 'inactive' && <span className="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">לא פעיל</span>}
                    </p>
                    {p.email && <a href={`mailto:${p.email}`} className="text-xs text-gray-500 hover:underline inline-flex items-center gap-1" dir="ltr"><Mail size={11} />{p.email}</a>}
                  </div>
                </div>

                <div className="flex items-center gap-2 min-w-[190px]">
                  {tel ? <>
                    <a href={tel} className="text-sm font-semibold tabular-nums text-gray-800 hover:text-brand-700 inline-flex items-center gap-1.5" dir="ltr"><Phone size={14} className="text-brand-600" />{p.phone}</a>
                    {wa && <a href={wa} target="_blank" rel="noreferrer" title="WhatsApp" className="p-1.5 rounded-lg hover:bg-emerald-50 text-emerald-600"><MessageCircle size={16} /></a>}
                  </> : <span className="text-xs text-gray-400">{t('אין טלפון')}</span>}
                </div>

                {isAdmin && <div className="min-w-[200px] text-xs" style={{ color: 'var(--text-dim)' }}>
                  {p.contact_name || p.contact_phone ? (
                    <span className="inline-flex items-center gap-1.5 flex-wrap"><UserRound size={12} />איש קשר נוסף: <b className="text-gray-700">{p.contact_name || '—'}</b>
                      {p.contact_phone && <a href={telLink(p.contact_phone)} className="tabular-nums text-brand-700 hover:underline" dir="ltr">{p.contact_phone}</a>}</span>
                  ) : <span className="text-gray-300">—</span>}
                </div>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
