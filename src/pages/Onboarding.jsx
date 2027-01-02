import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { CITY_NAMES } from '../lib/cities'
import { useAuth } from '../lib/AuthContext'

const STEPS = ['role', 'personal', 'vehicle', 'upi']

const s = {
  page: { minHeight: '100vh', background: '#111', padding: 24, display: 'flex', flexDirection: 'column' },
  header: { marginBottom: 32, paddingTop: 20 },
  step: { fontSize: 12, color: '#facc15', fontWeight: 600, marginBottom: 4 },
  title: { fontSize: 26, fontWeight: 800, color: '#fff', lineHeight: 1.2 },
  sub: { fontSize: 13, color: '#888', marginTop: 6 },
  card: { background: '#1a1a1a', borderRadius: 20, padding: 24, flex: 1 },
  label: { fontSize: 12, fontWeight: 600, color: '#aaa', marginBottom: 5, display: 'block' },
  input: {
    width: '100%', padding: '12px 14px', background: '#222',
    border: '1.5px solid #333', borderRadius: 10,
    color: '#fff', fontSize: 14, marginBottom: 14,
  },
  roleBtn: (active) => ({
    width: '100%', padding: 16, marginBottom: 10, borderRadius: 12,
    border: `2px solid ${active ? '#facc15' : '#333'}`,
    background: active ? 'rgba(250,204,21,0.1)' : 'transparent',
    color: active ? '#facc15' : '#aaa',
    fontSize: 14, fontWeight: active ? 700 : 400,
    textAlign: 'left', cursor: 'pointer',
  }),
  roleIcon: { fontSize: 24, marginBottom: 4, display: 'block' },
  roleTitle: { fontWeight: 700, marginBottom: 2 },
  roleDesc: { fontSize: 12, color: '#888', fontWeight: 400 },
  btnPrimary: {
    width: '100%', padding: 14, background: '#facc15',
    color: '#111', border: 'none', borderRadius: 10,
    fontSize: 15, fontWeight: 700, cursor: 'pointer', marginTop: 8,
  },
  btnSecondary: {
    width: '100%', padding: 12, background: 'transparent',
    color: '#888', border: '1px solid #333', borderRadius: 10,
    fontSize: 13, cursor: 'pointer', marginTop: 8,
  },
  infoBox: {
    background: 'rgba(250,204,21,0.1)', borderRadius: 10,
    padding: '12px 14px', marginBottom: 16, border: '1px solid rgba(250,204,21,0.3)',
  },
  infoText: { fontSize: 12, color: '#facc15', lineHeight: 1.6 },
  errMsg: { color: '#ef4444', fontSize: 12, marginBottom: 10 },
}

export default function Onboarding() {
  const { user, fetchProfile } = useAuth()
  const [step, setStep] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [form, setForm] = useState({
    role: '',
    full_name: '',
    city: '',            // no default: Hyderabad was pre-selected, so people elsewhere who missed it ended up there
    phone: user?.phone?.replace('+91', '') || '',
    email: user?.email || '',
    vehicle_model: '',
    vehicle_number: '',
    upi_id: '',
    referral_code: '',
  })

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  // ── Referral code live validation ──
  // 'idle' = nothing typed | 'checking' | 'valid' | 'invalid'
  const [refStatus, setRefStatus] = useState('idle')
  const [refName, setRefName] = useState('')

  useEffect(() => {
    const code = form.referral_code?.trim().toUpperCase()
    if (!code) { setRefStatus('idle'); setRefName(''); return }
    setRefStatus('checking')
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('profiles').select('full_name').eq('referral_code', code).maybeSingle()
      if (data) { setRefStatus('valid'); setRefName(data.full_name || '') }
      else { setRefStatus('invalid'); setRefName('') }
    }, 500)
    return () => clearTimeout(t)
  }, [form.referral_code])

  async function finish() {
    setError('')
    setLoading(true)

    const referralCode = form.referral_code?.trim().toUpperCase()

    // Find referrer if code entered
    let referrerId = null
    if (referralCode) {
      const { data: referrer } = await supabase
        .from('profiles').select('id').eq('referral_code', referralCode).maybeSingle()
      if (referrer) referrerId = referrer.id
    }

    // Wait for auth session to fully establish
    await new Promise(r => setTimeout(r, 1500))

    // Make sure we have a valid user session
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) {
      setError('Session expired. Please sign in again.')
      setLoading(false)
      return
    }

    const profileData = {
      id: session.user.id,
      full_name: form.full_name,
      phone: form.phone,
      email: session.user.email,
      role: form.role,
      vehicle_model: form.vehicle_model || null,
      vehicle_number: form.vehicle_number?.toUpperCase() || null,
      upi_id: form.upi_id || null,
      onboarding_complete: true,
      consent_given: form.consent_given || false,
      city: form.city,
      referred_by: referrerId ? referralCode : null,
    }

    // Update the row the sign-up trigger made; insert it if that trigger did not. (A plain "upsert" needs to read
    // the private columns, which phones are not allowed to do.)
    const saveProfile = async () => {
      const { data: upd, error: e1 } = await supabase.from('profiles').update(profileData).eq('id', profileData.id).select('id')
      if (e1 || upd?.length) return { error: e1 }
      return supabase.from('profiles').insert(profileData)
    }
    const { error } = await saveProfile()
    if (error) {
      // Retry after longer delay
      await new Promise(r => setTimeout(r, 2000))
      const { error: error2 } = await saveProfile()
      if (error2) {
        console.error('Profile creation error:', error2)
        setError('Something went wrong. Please try again or contact support@carpoolkaro.com')
        setLoading(false)
        return
      }
    }

    // Fix referral code — generate from name+phone now that we have both
    const firstName = form.full_name.trim().split(' ')[0].slice(0, 8).toUpperCase()
    const last3 = form.phone.replace(/\D/g, '').slice(-3)
    const newCode = firstName + last3
    const { data: currentProfile } = await supabase.from('profiles').select('referral_code').eq('id', session.user.id).single()
    if (!currentProfile?.referral_code || /^[0-9A-F]{6}$/i.test(currentProfile.referral_code) || currentProfile.referral_code.startsWith('USER')) {
      await supabase.from('profiles').update({ referral_code: newCode }).eq('id', session.user.id)
    }

    // ₹10 signup bonus is created server-side by the on_onboarding_complete
    // trigger, exactly once. The client must not touch wallets.

    // Handle referral atomically via SQL function
    if (referralCode && referrerId) {
      await supabase.rpc('complete_onboarding_referral', {
        p_new_user_id: user.id,
        p_referral_code: referralCode,
        p_new_user_name: form.full_name,
      })
    }

    setLoading(false)
    fetchProfile(user.id)
  }

  async function next() {
    // Strict validation
    if (STEPS[step] === 'role' && !form.role) {
      setError('Please select your role to continue'); return
    }
    if (STEPS[step] === 'personal') {
      if (!form.full_name?.trim()) { setError('Name is required'); return }
      if (form.full_name.trim().length < 3) { setError('Enter your full name (at least 3 characters)'); return }
      if (!form.phone?.trim()) { setError('Phone number is required'); return }
      const digits = form.phone.replace(/\D/g, '')
      if (digits.length !== 10) { setError('Enter a valid 10-digit phone number'); return }
      if (!form.city) { setError('Please select your city'); return }
      if (!/^[6-9]/.test(digits)) { setError('Enter a valid Indian mobile number'); return }

      // Check for duplicate phone number
      // Phone numbers are private, so the server answers yes/no instead of showing the row.
      const { data: taken } = await supabase.rpc('ck_phone_taken', { p_phone: digits })
      if (taken === true) {
        setError('⚠️ This number is already registered. Please use a different number or contact support@carpoolkaro.com')
        return
      }

      // Referral code entered but not found in our database
      const refCode = form.referral_code?.trim().toUpperCase()
      if (refCode) {
        if (refStatus === 'checking') { setError('Checking referral code, please wait...'); return }
        if (refStatus === 'invalid') {
          setError(`⚠️ Referral code "${refCode}" doesn't exist. Please check the spelling, or clear the field to continue without a referral.`)
          return
        }
      }

      // Riders skip vehicle AND upi — go straight to finish (after consent)
      if (form.role === 'rider') {
        if (!form.consent_given) { setError('Please read and accept the terms to continue'); return }
        setError('')
        finish()
        return
      }
    }
    if (STEPS[step] === 'vehicle') {
      // Indian plate: 2 letters + 1-2 digits + 1-3 letters + 4 digits
      // e.g. TS09AB1234, AP16TG5678. Spaces removed, case-insensitive.
      const plate = (form.vehicle_number || '').replace(/[\s-]/g, '').toUpperCase()
      if (!form.vehicle_model?.trim()) { setError('Enter your vehicle model'); return }
      if (!plate) { setError('Enter your vehicle number'); return }
      if (!/^[A-Z]{2}[0-9]{1,2}[A-Z]{1,3}[0-9]{4}$/.test(plate)) {
        setError('Enter a valid vehicle number (e.g. TS09AB1234)'); return
      }
    }

    setError('')
    setStep(s => s + 1)
  }

  const currentStep = STEPS[step]
  const isRider = form.role === 'rider'
  const totalSteps = isRider ? 2 : 4

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div style={s.step}>Step {step + 1} of {totalSteps}</div>
        <div style={s.title}>
          {currentStep === 'role' && 'How will you use CarpoolKaro?'}
          {currentStep === 'personal' && 'Tell us about yourself'}
          {currentStep === 'vehicle' && 'Your vehicle details'}
          {currentStep === 'upi' && 'Set up instant payments'}
        </div>
        <div style={s.sub}>
          {currentStep === 'role' && 'You can always change this later in Settings'}
          {currentStep === 'personal' && 'Your name will be shown to co-riders'}
          {currentStep === 'vehicle' && 'Riders will see this when booking your seat'}
          {currentStep === 'upi' && 'Required for drivers to receive fare payments'}
        </div>
      </div>

      <div style={s.card}>
        {error && <div style={s.errMsg}>{error}</div>}

        {/* STEP 1 — Role */}
        {currentStep === 'role' && (
          <>
            {[
              { value: 'driver', icon: '🚗', title: 'I have a car — I give rides', desc: 'Post your daily route and earn money from empty seats' },
              { value: 'rider', icon: '🙋', title: 'I need a ride — I book seats', desc: 'Find affordable carpools on your daily commute' },
              { value: 'both', icon: '🔄', title: 'Both — I do both', desc: 'Some days I drive, some days I need a ride' },
            ].map(opt => (
              <button key={opt.value} style={s.roleBtn(form.role === opt.value)} onClick={() => set('role', opt.value)}>
                <span style={s.roleIcon}>{opt.icon}</span>
                <div style={s.roleTitle}>{opt.title}</div>
                <div style={s.roleDesc}>{opt.desc}</div>
              </button>
            ))}
          </>
        )}

        {/* STEP 2 — Personal */}
        {currentStep === 'personal' && (
          <>
            <label style={s.label}>Full Name *</label>
            <input style={s.input} placeholder="Your full name" value={form.full_name} onChange={e => set('full_name', e.target.value)} />
            <label style={s.label}>Phone Number *</label>
            <input style={s.input} placeholder="10-digit mobile number" value={form.phone} onChange={e => set('phone', e.target.value)} readOnly={!!user?.phone} />
            <label style={s.label}>Your City *</label>
            <select style={{ ...s.input, background: '#1a1a1a', color: '#fff' }} value={form.city} onChange={e => set('city', e.target.value)}>
              <option value="" disabled>Select your city</option>
              {CITY_NAMES.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <label style={s.label}>Referral Code (optional)</label>
            <input style={{
                ...s.input, textTransform: 'uppercase', letterSpacing: 3,
                border: refStatus === 'invalid' ? '2px solid #dc2626'
                      : refStatus === 'valid' ? '2px solid #16a34a'
                      : s.input.border,
                marginBottom: refStatus === 'idle' ? s.input.marginBottom : 4,
              }}
              placeholder="Friend's code — get ₹10 bonus!"
              value={form.referral_code}
              onChange={e => set('referral_code', e.target.value.toUpperCase().slice(0, 15))}
            />
            {refStatus === 'checking' && (
              <div style={{ fontSize: 12, color: '#888', marginBottom: 12 }}>⏳ Checking code...</div>
            )}
            {refStatus === 'valid' && (
              <div style={{ fontSize: 12, color: '#16a34a', fontWeight: 600, marginBottom: 12 }}>
                ✅ Valid code{refName ? ` — referred by ${refName}` : ''}
              </div>
            )}
            {refStatus === 'invalid' && (
              <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600, marginBottom: 12 }}>
                ❌ This referral code doesn't exist. Check the spelling, or leave it blank.
              </div>
            )}
            {/* Consent on personal step for RIDERS (their last step) */}
            {isRider && (
              <div style={{ background: '#f8f9fa', borderRadius: 12, padding: 14, marginTop: 8, border: '1px solid #e5e7eb' }}>
                <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.consent_given || false} onChange={e => set('consent_given', e.target.checked)}
                    style={{ marginTop: 3, flexShrink: 0, width: 16, height: 16, accentColor: '#111' }} />
                  <div style={{ fontSize: 12, color: '#555', lineHeight: 1.6 }}>
                    I agree to share my name and phone with matched car owners. CarpoolKaro is a <strong>technology platform only</strong>. By joining I accept the{' '}
                    <a href="/terms" style={{ color: '#111', fontWeight: 700 }}>Terms & Privacy Policy</a>.
                  </div>
                </label>
              </div>
            )}
          </>
        )}

        {/* STEP 3 — Vehicle (drivers only) */}
        {currentStep === 'vehicle' && (
          <>
            <label style={s.label}>Vehicle Model *</label>
            <input style={s.input} placeholder="e.g. Tata Nexon, Hyundai Creta" value={form.vehicle_model} onChange={e => set('vehicle_model', e.target.value)} />
            <label style={s.label}>Vehicle Number *</label>
            <input style={s.input} placeholder="e.g. TS09AB1234" value={form.vehicle_number} onChange={e => set('vehicle_number', e.target.value.toUpperCase())} />
          </>
        )}

        {/* STEP 4 — UPI */}
        {currentStep === 'upi' && (
          <>
            <div style={s.infoBox}>
              <div style={s.infoText}>
                💡 <strong>Why we need your UPI ID?</strong>{'\n\n'}
                CarpoolKaro processes all payments instantly.{'\n'}
                {form.role !== 'rider'
                  ? '• When a rider books your seat, ₹ goes to your UPI ID in minutes\n• No waiting, no bank transfers'
                  : '• When you book a seat, the fare goes directly to the Car Owner'}
                {'\n'}• We collect only ₹2 platform fee
              </div>
            </div>
            <label style={s.label}>Your UPI ID *</label>
            <input style={s.input} placeholder="e.g. 9876543210@upi or name@okaxis" value={form.upi_id} onChange={e => set('upi_id', e.target.value)} />
            <div style={{ fontSize: 11, color: '#666', marginTop: -8, marginBottom: 14 }}>
              Examples: 9876543210@paytm · name@okaxis · name@ybl
            </div>
          </>
        )}

        {/* Navigation */}
        {(currentStep === 'role' || (currentStep === 'personal' && !isRider) || currentStep === 'vehicle') ? (
          <button style={s.btnPrimary} onClick={next}>Continue →</button>
        ) : currentStep === 'personal' && isRider ? (
          <button style={{ ...s.btnPrimary, opacity: form.consent_given ? 1 : 0.5 }}
            onClick={next} disabled={loading}>
            {loading ? 'Setting up...' : '🎉 Join CarpoolKaro'}
          </button>
        ) : (
          <>
            {/* Legal consent — Point 5 & 6 */}
            <div style={{ background: '#f8f9fa', borderRadius: 12, padding: 14, marginBottom: 16, border: '1px solid #e5e7eb' }}>
              <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={form.consent_given || false}
                  onChange={e => set('consent_given', e.target.checked)}
                  style={{ marginTop: 3, flexShrink: 0, width: 16, height: 16, accentColor: '#111' }}
                />
                <div style={{ fontSize: 12, color: '#555', lineHeight: 1.6 }}>
                  I agree to share my name and phone number with matched co-riders for ride coordination purposes.
                  I understand that CarpoolKaro is a <strong>technology platform only</strong> and does not own vehicles or employ drivers.
                  Users are responsible for their own safety during rides. By joining, I accept the{' '}
                  <a href="/terms" style={{ color: '#111', fontWeight: 700 }}>Terms of Use & Privacy Policy</a>.
                </div>
              </label>
            </div>
            <button style={{
              ...s.btnPrimary,
              opacity: form.consent_given ? 1 : 0.5,
              cursor: form.consent_given ? 'pointer' : 'default',
            }} onClick={() => {
              if (!form.consent_given) { setError('Please read and accept the terms to continue'); return }
              // Validate UPI for drivers — a wrong UPI silently breaks every
              // rider's payment. Format: something@bank (letters/digits/.-_ then
              // @ then letters). e.g. 9876543210@paytm, name@okaxis.
              const upi = (form.upi_id || '').trim()
              if (!upi) { setError('Enter your UPI ID so riders can pay you'); return }
              if (!/^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,}$/.test(upi)) {
                setError('Enter a valid UPI ID (e.g. 9876543210@paytm or name@okaxis)'); return
              }
              finish()
            }} disabled={loading}>
              {loading ? 'Setting up...' : '🎉 Enter CarpoolKaro'}
            </button>
          </>
        )}

        {step > 0 && (
          <button style={s.btnSecondary} onClick={() => { setStep(s => s - 1); setError('') }}>← Back</button>
        )}
      </div>
    </div>
  )
}
