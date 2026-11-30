'use client'

import { ChangeEvent, FormEvent, ReactNode, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import AppShell from '@/components/AppShell'
import PageSection from '@/components/PageSection'
import Journey from '@/components/overview/Journey'
import RequireAuth from '@/components/RequireAuth'
import RoutineEditor from '@/components/RoutineEditor'
import Segmented from '@/components/Segmented'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { api, currentEmail } from '@/lib/api'
import { publishRoutine } from '@/lib/day-line'
import { INDIAN_CITIES } from '@/lib/filters'
import { Goal, goalFromSentence, GOALS } from '@/lib/goals'
import { readPersisted, usePersistentState } from '@/lib/persistent-state'
import type { Routine } from '@/lib/routine'

function formatDate(iso: string | null) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  } catch {
    return ''
  }
}

/** What deleting takes with it. A safety statement, so it is said both beside the button and in the dialog that asks. */
const DELETE_WARNING = 'Removes your profile, resume, tracker, interviews, outreach, saved events and practice. This cannot be undone.'

/** A label above its field, tied to it by `id`. */
function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div className="grid content-start gap-2">
    <Label htmlFor={id}>{label}</Label>
    {children}
  </div>
}

/**
 * A switch or a checkbox with its words. The label is the row: it is the tap target (44px) and takes the
 * click. The control is centred in a slot as wide as the Switch (42px), so the words of every row start at the same x
 * and the checkbox sits under the switch's centre.
 */
function ToggleRow({ label, children }: { label: string; children: ReactNode }) {
  return <Label className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm text-foreground">
    <span className="flex w-[42px] shrink-0 items-center justify-center">{children}</span>
    {label}
  </Label>
}

export default function SettingsPage() {
  // Fields are persisted, and marked dirty on the first edit, so edits made
  // before a visit to another page are still here — not overwritten by the
  // saved profile — until the user saves them.
  const [name, setName] = usePersistentState('settings.name', '')
  const [headline, setHeadline] = usePersistentState('settings.headline', '')
  const [roles, setRoles] = usePersistentState('settings.roles', '')
  const [locations, setLocations] = usePersistentState('settings.locations', '')
  const [years, setYears] = usePersistentState('settings.years', '')
  const [skills, setSkills] = usePersistentState('settings.skills', '')
  const [remote, setRemote] = usePersistentState('settings.remote', false)
  const [digest, setDigest] = usePersistentState('settings.digest', false)
  // Offered only when this server can send mail; without it the switch would promise nothing.
  const [mailEnabled, setMailEnabled] = useState(false)
  // A goal sentence written some other way is left as it is until the user picks one here.
  const [goal, setGoal] = usePersistentState<Goal | ''>('settings.goal', '')
  const [dirty, setDirty] = usePersistentState('settings.dirty', false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(''); const [error, setError] = useState('')
  // An edit makes the last "Saved." untrue, so it goes.
  const edit = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setDirty(true); setMessage('') }

  const [resumeName, setResumeName] = useState<string | null>(null)
  const [resumeSavedAt, setResumeSavedAt] = useState<string | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [resumeError, setResumeError] = useState('')
  const resumeInput = useRef<HTMLInputElement>(null)

  // The routine has its own form and its own save, apart from the profile's.
  const [routine, setRoutine] = useState<Routine | null>(null)
  const [routineError, setRoutineError] = useState('')

  useEffect(() => {
    api.routine.get().then(setRoutine).catch(() => setRoutineError('Could not load your routine.'))

    // The saved resume is what the dashboard compares against the target roles
    // below, so it is loaded and replaced right here alongside them.
    api.resumes.me().then(saved => {
      if (saved) { setResumeName(saved.filename); setResumeSavedAt(saved.updated_at) }
    }).catch(() => setResumeError('Could not load your resume.'))

    api.profile.get().then(result => {
      setMailEnabled(Boolean(result.mail_enabled))
      if (readPersisted<boolean>('settings.dirty')) return
      const profile = result.profile || {}
      setName(String(profile.full_name || ''))
      setHeadline(String(profile.headline || ''))
      setRoles(Array.isArray(profile.target_roles) ? profile.target_roles.join(', ') : '')
      setLocations(Array.isArray(profile.target_locations) ? profile.target_locations.join(', ') : '')
      setYears(profile.years_experience == null ? '' : String(profile.years_experience))
      setSkills(Array.isArray(profile.skills) ? profile.skills.map((item: unknown) => typeof item === 'string' ? item : (item as { name?: string }).name || '').join(', ') : '')
      setRemote(Boolean(profile.is_remote_preferred))
      setDigest(Boolean(profile.digest_email))
      setGoal(goalFromSentence(profile.career_goals) ?? '')
    }).catch(err => setError(err instanceof Error ? err.message : 'Could not load profile.'))
  }, [])

  function list(value: string) { return value.split(',').map(v => v.trim()).filter(Boolean) }

  async function handleResume(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setResumeError(''); setExtracting(true)
    try {
      const saved = await api.resumes.extractText(file)
      setResumeName(saved.filename); setResumeSavedAt(saved.updated_at)
    } catch (err) {
      setResumeError(err instanceof Error ? err.message : 'Could not read that file.')
    } finally {
      setExtracting(false)
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setMessage(''); setError(''); setSaving(true)
    const parsedYears = years.trim() === '' ? null : Number(years)
    if (parsedYears != null && (Number.isNaN(parsedYears) || parsedYears < 0 || parsedYears > 60)) {
      setError('Years of experience must be a number between 0 and 60.'); setSaving(false); return
    }
    try {
      await api.profile.save({
        full_name: name,
        headline,
        target_roles: list(roles),
        target_locations: list(locations),
        years_experience: parsedYears,
        skills: list(skills),
        is_remote_preferred: remote,
        ...(mailEnabled ? { digest_email: digest } : {}),
        ...(goal ? { career_goals: GOALS.find(g => g.value === goal)?.sentence } : {}),
      })
      setDirty(false)
      setMessage('Saved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save profile.')
    } finally {
      setSaving(false)
    }
  }

  return <RequireAuth><AppShell narrow>
    <header className="day-title">
      <div className="day-head">
        {/* Rule 5's page title (28–32px, w600). `.day-h1` is wider than that and is shared by pages not yet moved. */}
        <h1 className="m-0 font-display text-[28px] font-semibold leading-[1.15] min-[700px]:text-[32px]">Settings</h1>
      </div>
    </header>

    <div className="grid gap-6">
      <PageSection id="settings-profile" title="Profile" first>
        <form className="grid gap-5" onSubmit={save}>
          <div className="grid justify-items-start gap-2 max-[699px]:[&_.seg-item]:min-h-11">
            <Label asChild><span>What brings you here</span></Label>
            <Segmented label="What brings you here" options={GOALS.map(g => ({ value: g.value, label: g.title }))} value={goal || 'both'} onChange={edit(setGoal)} />
          </div>
          <div className="grid gap-x-4 gap-y-5 min-[700px]:grid-cols-2">
            <Field id="settings-name" label="Full name">
              <Input id="settings-name" autoComplete="name" value={name} onChange={e => edit(setName)(e.target.value)} />
            </Field>
            <Field id="settings-headline" label="Professional headline">
              <Input id="settings-headline" autoComplete="off" value={headline} onChange={e => edit(setHeadline)(e.target.value)} placeholder="e.g. Product designer focused on fintech" />
            </Field>
            <Field id="settings-roles" label="Target roles">
              <Input id="settings-roles" autoComplete="off" value={roles} onChange={e => edit(setRoles)(e.target.value)} placeholder="Product Designer, UX Researcher" />
            </Field>
            <Field id="settings-locations" label="Preferred locations">
              <Input id="settings-locations" autoComplete="off" list="settings-cities" value={locations} onChange={e => edit(setLocations)(e.target.value)} placeholder="Bengaluru, Remote" />
              <datalist id="settings-cities">{INDIAN_CITIES.map(city => <option key={city} value={city} />)}</datalist>
            </Field>
            <Field id="settings-years" label="Years of experience">
              <Input id="settings-years" autoComplete="off" type="number" min={0} max={60} step={0.5} value={years} onChange={e => edit(setYears)(e.target.value)} placeholder="e.g. 4" />
            </Field>
            <Field id="settings-skills" label="Skills">
              <Input id="settings-skills" autoComplete="off" value={skills} onChange={e => edit(setSkills)(e.target.value)} placeholder="Figma, User research, Systems thinking" />
            </Field>
          </div>
          <div className="grid">
            <ToggleRow label="Prefer remote opportunities">
              <Checkbox checked={remote} onCheckedChange={checked => edit(setRemote)(checked === true)} />
            </ToggleRow>
            {mailEnabled && <ToggleRow label="Morning email">
              <Switch checked={digest} onCheckedChange={edit(setDigest)} />
            </ToggleRow>}
          </div>
          {error && <p className="form-error m-0" role="alert">{error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
            {dirty && !saving && <Badge variant="warning">Unsaved</Badge>}
            {message && <p className="success-message m-0" role="status">{message}</p>}
          </div>
        </form>
      </PageSection>

      <PageSection id="settings-day" title="Day">
        {routineError && <p className="form-error m-0" role="alert">{routineError}</p>}
        {routine && <RoutineEditor initial={routine.blocks} onSaved={saved => publishRoutine(saved, currentEmail())} />}
      </PageSection>

      <PageSection id="settings-resume" title="Resume">
        {resumeError && <p className="form-error m-0" role="alert">{resumeError}</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          {resumeName && <div className="grid min-w-0 gap-1">
            {resumeSavedAt && <p className="m-0 text-[13px] text-faint">Saved {formatDate(resumeSavedAt)}</p>}
            <p className="m-0 break-words text-[15px] font-semibold leading-[1.3] text-foreground">{resumeName}</p>
          </div>}
          <Button type="button" variant="secondary" disabled={extracting} onClick={() => resumeInput.current?.click()}>
            {extracting ? 'Reading…' : resumeName ? 'Replace resume' : 'Upload resume'}
          </Button>
          <input ref={resumeInput} type="file" accept=".pdf,.docx,.txt" hidden aria-label="Resume file" onChange={handleResume} />
        </div>
      </PageSection>

      <AccountSection />

      <Journey />
    </div>
  </AppShell></RequireAuth>
}

/** The account itself: a new password, and deleting the account with everything in it. */
function AccountSection() {
  const router = useRouter()
  const [current, setCurrent] = useState(''); const [next, setNext] = useState(''); const [repeat, setRepeat] = useState('')
  const [pwBusy, setPwBusy] = useState(false); const [pwMessage, setPwMessage] = useState(''); const [pwError, setPwError] = useState('')
  const [deleting, setDeleting] = useState(false); const [confirmPassword, setConfirmPassword] = useState('')
  const [delBusy, setDelBusy] = useState(false); const [delError, setDelError] = useState('')
  const deletePassword = useRef<HTMLInputElement>(null)

  // Submitting disables the button that had focus, and focus falls to the page behind: after a refusal it
  // goes back to the password, which is what is retyped.
  useEffect(() => {
    if (!delBusy && delError) deletePassword.current?.focus()
  }, [delBusy, delError])

  // An edit makes the last "Password changed." untrue, as it does the profile's and the routine's "Saved.".
  const editPassword = (set: (value: string) => void) => (e: ChangeEvent<HTMLInputElement>) => { set(e.target.value); setPwMessage('') }

  async function changePassword(e: FormEvent) {
    e.preventDefault()
    setPwMessage(''); setPwError('')
    if (next !== repeat) { setPwError('The new passwords do not match.'); return }
    setPwBusy(true)
    try {
      await api.auth.changePassword(current, next)
      setCurrent(''); setNext(''); setRepeat('')
      setPwMessage('Password changed.')
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Could not change your password.')
    } finally {
      setPwBusy(false)
    }
  }

  async function deleteAccount(e: FormEvent) {
    e.preventDefault()
    setDelError(''); setDelBusy(true)
    try {
      await api.auth.deleteAccount(confirmPassword)
      router.push('/')
    } catch (err) {
      setDelError(err instanceof Error ? err.message : 'Could not delete your account.')
      setDelBusy(false)
    }
  }

  // Closing the dialog forgets what was typed in it. While the request is out it stays open.
  function setDialogOpen(open: boolean) {
    if (delBusy) return
    setDeleting(open)
    if (!open) { setConfirmPassword(''); setDelError('') }
  }

  return <PageSection id="settings-account" title="Account">
    <form className="grid max-w-sm gap-5" onSubmit={changePassword}>
      <Field id="account-current" label="Current password">
        <Input id="account-current" type="password" autoComplete="current-password" required value={current} onChange={editPassword(setCurrent)} />
      </Field>
      <Field id="account-new" label="New password">
        <Input id="account-new" type="password" autoComplete="new-password" minLength={8} required value={next} onChange={editPassword(setNext)} placeholder="At least 8 characters" />
      </Field>
      <Field id="account-repeat" label="Repeat the new password">
        <Input id="account-repeat" type="password" autoComplete="new-password" required value={repeat} onChange={editPassword(setRepeat)} />
      </Field>
      {pwError && <p className="form-error m-0" role="alert">{pwError}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pwBusy}>{pwBusy ? 'Changing…' : 'Change password'}</Button>
        {pwMessage && <p className="success-message m-0" role="status">{pwMessage}</p>}
      </div>
    </form>

    <Separator className="bg-line-soft" />

    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <p className="m-0 max-w-[520px] text-sm leading-5 text-muted-foreground">{DELETE_WARNING}</p>
      <Dialog open={deleting} onOpenChange={setDialogOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="destructive">Delete account</Button>
        </DialogTrigger>
        <DialogContent closeDisabled={delBusy}>
          <DialogHeader>
            <DialogTitle>Delete account</DialogTitle>
            <DialogDescription>{DELETE_WARNING}</DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={deleteAccount}>
            <Field id="delete-password" label="Password">
              <Input id="delete-password" ref={deletePassword} type="password" autoComplete="current-password" required autoFocus value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} />
            </Field>
            {delError && <p className="form-error m-0" role="alert">{delError}</p>}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost" size="sm" disabled={delBusy}>Cancel</Button>
              </DialogClose>
              <Button type="submit" variant="destructive" size="sm" disabled={delBusy}>{delBusy ? 'Deleting…' : 'Delete everything'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  </PageSection>
}
