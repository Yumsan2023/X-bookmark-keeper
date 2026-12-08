import { Fragment } from 'react'

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!text) return null
  const clean = terms.map((t) => t.trim()).filter((t) => t.length >= 1)
  if (!clean.length) return <>{text}</>
  const sorted = [...new Set(clean)].sort((a, b) => b.length - a.length).slice(0, 12)
  const re = new RegExp(`(${sorted.map(escapeRegExp).join('|')})`, 'gi')
  const parts = text.split(re)
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="hl">
            {part}
          </mark>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  )
}
