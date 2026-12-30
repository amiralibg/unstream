import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { discover } from './api'
import { edition, localDay, taste, type Issue } from './discovery'
import type { Listen } from './listening'

const storageKey = 'unstream:edition:v1'
function restore(): Issue | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (
      Number.isInteger(value?.day) &&
      ['mix', 'feature', 'daily'].every((k) => Array.isArray(value[k]))
    )
      return value
  } catch {
    /* Storage may be disabled. */
  }
}

export function useEdition(history: Listen[], artist: string) {
  const [day, setDay] = useState(() => localDay(new Date()))
  useEffect(() => {
    const timer = setInterval(() => setDay(localDay(new Date())), 60000)
    return () => clearInterval(timer)
  }, [])
  const [storageError, setStorageError] = useState(false)
  const [saved, setSaved] = useState(restore)
  const profile = taste(history, Date.now())
  const artists = artist ? [artist] : profile.slice(0, 4).map((p) => p.artist)
  const current = artist ? undefined : saved
  const ready =
    current?.day === day &&
    current.daily.length > 0 &&
    current.feature.length > 0 &&
    current.mix.length > 0
  const query = useQuery({
    queryKey: ['discovery', day, artists],
    queryFn: ({ signal }) => discover(artists, signal),
    enabled: !!artists.length && !ready,
    staleTime: 3600000,
    retry: false,
  })
  const data = query.data
  useEffect(() => {
    if (!data || artist || ready || !history.length) return
    const issue = edition(data, history, day, saved)
    if (!issue.daily.length && !issue.feature.length && !issue.mix.length) return
    if (
      saved?.day === day &&
      saved.daily.length === issue.daily.length &&
      saved.feature.length === issue.feature.length &&
      saved.mix.length === issue.mix.length
    )
      return
    setSaved(issue)
    try {
      localStorage.setItem(storageKey, JSON.stringify(issue))
    } catch {
      setStorageError(true)
    }
  }, [day, history, data, artist, ready, saved])
  function forget() {
    setSaved(undefined)
    try {
      localStorage.removeItem(storageKey)
    } catch {
      setStorageError(true)
    }
  }
  const issue = ready ? current : data ? edition(data, history, day, current) : current
  return { profile, issue, query, forget, day, storageError }
}
