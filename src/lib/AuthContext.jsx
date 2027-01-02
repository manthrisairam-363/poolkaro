import { createContext, useContext, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { removePushFromDevice } from './pushNotifications'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  // true = we could not reach the server to load the profile (NOT "no profile")
  const [profileError, setProfileError] = useState(false)

  useEffect(() => {
    // Get current session on mount
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null)
      if (session?.user) fetchProfile(session.user.id)
      else setLoading(false)
    })

    // Listen for auth changes (login/logout)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
      if (session?.user) fetchProfile(session.user.id)
      else { setProfile(null); setLoading(false) }
    })

    return () => subscription.unsubscribe()
  }, [])

  async function fetchProfile(userId) {
    const { data, error } = await supabase
      .from('profiles_view')   // phone, email and UPI are only readable through this view
      .select('*')
      .eq('id', userId)
      .single()

    // PGRST116 = no row found → genuinely a new user, onboarding is correct.
    // Any other error (offline, timeout, server down) must NOT be mistaken for
    // "no profile", otherwise an existing user is dumped into onboarding.
    if (error && error.code !== 'PGRST116') {
      setProfileError(true)
      setLoading(false)
      return
    }

    setProfileError(false)
    setProfile(data ?? null)
    setLoading(false)
  }

  async function signOut() {
    await removePushFromDevice()   // needs the session, so before signing out
    await supabase.auth.signOut()
    setUser(null)
    setProfile(null)
  }

  return (
    <AuthContext.Provider value={{ user, profile, loading, profileError, signOut, fetchProfile }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
