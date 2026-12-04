import { describe, expect, it } from 'vitest'
import { escapeHtml } from './html'

describe('escapeHtml', () => {
  it('neutralises markup in a place name', () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)">Tom's & Co`)).toBe(
      '&#60;img src=x onerror=&#34;alert(1)&#34;&#62;Tom&#39;s &#38; Co'
    )
  })
})
