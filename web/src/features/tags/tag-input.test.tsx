import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { vi } from 'vitest'

import { pickImage } from '@/features/pictures/paste-image-dialog'
import { replaceOp } from '@/features/tracks/find-replace-dialog'
import { serverUrlStore, tokenStore } from '@/lib/connection'

import { currentPart, TagInput } from './tag-input'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

function Field({ initial = '', field = 'label' }: { initial?: string; field?: string }) {
  const [v, setV] = useState(initial)
  return (
    <label>
      Label
      <TagInput field={field} value={v} onValue={setV} />
    </label>
  )
}

describe('TagInput', () => {
  it('suggests existing values for the part after the last ";" and picks one with the keyboard', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    const asked: string[] = []
    fetchMock.mockImplementation(async (input) => {
      const url = new URL((input as Request).url)
      asked.push(`${url.searchParams.get('field')}:${url.searchParams.get('prefix')}`)
      return new Response(JSON.stringify(['Warp', 'Warner']), {
        headers: { 'Content-Type': 'application/json' },
      })
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Field initial="Ninja Tune;" />
      </QueryClientProvider>,
    )
    const box = screen.getByRole('combobox', { name: 'Label' })
    await userEvent.type(box, ' W')
    const list = await screen.findByRole('listbox')
    expect(asked).toContain('label:W')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Warp', 'Warner'])
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
    expect(box).toHaveValue('Ninja Tune; Warp')
    expect(list).not.toBeInTheDocument()

    await userEvent.type(box, '; W')
    await screen.findByRole('listbox')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    expect(box).toHaveValue('Ninja Tune; Warp; W')
  })

  it('suggests nothing for a year', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    fetchMock.mockClear()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Field field="date" />
      </QueryClientProvider>,
    )
    await userEvent.type(screen.getByRole('combobox', { name: 'Label' }), '19')
    await new Promise((r) => setTimeout(r, 300)) // longer than the wait before it asks
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('splits off the part being typed', () => {
    expect(currentPart('Rock')).toEqual({ head: '', part: 'Rock' })
    expect(currentPart('Rock;  Po')).toEqual({ head: 'Rock; ', part: 'Po' })
  })
})

describe('find and replace', () => {
  it('replaces part of a value as text, or a whole value as an anchored, escaped pattern', () => {
    expect(replaceOp('genre', 'Hip', 'Hip-', true, false)).toEqual({
      op: 'replace',
      field: 'genre',
      find: 'Hip',
      replace: 'Hip-',
      regex: false,
      case_sensitive: true,
    })
    expect(replaceOp('artist', ' AC/DC (live) ', 'A\\B', false, true)).toMatchObject({
      find: '^AC/DC \\(live\\)$',
      replace: 'A\\\\B',
      regex: true,
      case_sensitive: false,
    })
  })
})

describe('paste image', () => {
  it('takes a PNG or JPEG and explains anything else', () => {
    const png = new Blob(['x'], { type: 'image/png' })
    expect(pickImage([new Blob(['t'], { type: 'text/plain' }), png])).toBe(png)
    expect(pickImage([new Blob(['x'], { type: 'image/gif' })])).toMatch(/JPEG or PNG/)
    expect(pickImage([])).toMatch(/no image/)
  })
})
