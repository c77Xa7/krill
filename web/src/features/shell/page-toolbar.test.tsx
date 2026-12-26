import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Filter } from 'lucide-react'
import { useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { withText } from '@/features/tracks/filter-builder'

import { PageSearch } from './page-toolbar'
import { ViewControl, ViewMenu } from './view-menu'

function Harness() {
  const [value, setValue] = useState('')
  return (
    <>
      <PageSearch value={value} onChange={setValue} label="Search labels" />
      <output>{value}</output>
    </>
  )
}

describe('PageSearch', () => {
  it('asks which search, then opens to a focused box, filters as you type, and Escape clears and closes it', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const button = screen.getByRole('button', { name: 'Search' })
    await user.click(button)
    expect(screen.getByRole('menuitem', { name: /Search everything/ })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Search labels' }))
    const box = screen.getByRole('searchbox', { name: 'Search labels' })
    expect(box).toHaveFocus()
    await user.type(box, 'warp')
    expect(screen.getByRole('status')).toHaveTextContent('warp')

    await user.keyboard('{Escape}')
    expect(screen.getByRole('status')).toHaveTextContent('')
    expect(button).toHaveAccessibleName('Search')
    expect(button).toHaveFocus()
  })
})

describe('ViewMenu', () => {
  it('shows how many filters are on, and opens the picked control and Favourites only', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    const onToggle = vi.fn()
    render(
      <ViewMenu
        filter={
          <ViewControl id="filter" Icon={Filter} label="Filter" detail="2 on" count={2} onOpen={onOpen}>
            {(trigger, panel) => (
              <Popover {...panel.root}>
                <PopoverTrigger asChild>{trigger}</PopoverTrigger>
                <PopoverContent {...panel.content}>
                  <input aria-label="Genre" />
                </PopoverContent>
              </Popover>
            )}
          </ViewControl>
        }
        favourites={{ on: false, onToggle }}
      />,
    )
    const button = screen.getByRole('button', { name: /^View options ?, 2 on$/ })
    await user.click(button)
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Favourites only' }))
    expect(onToggle).toHaveBeenCalledOnce()

    await user.click(button)
    await user.click(screen.getByRole('menuitem', { name: /^Filter/ }))
    expect(onOpen).toHaveBeenCalledOnce()
    expect(await screen.findByRole('textbox', { name: 'Genre' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Genre' })).toBeNull()
    expect(button).toHaveFocus()
  })
})

describe('withText', () => {
  it('adds the search as any-field rules beside the filter', () => {
    const rule = { field: 'genre', op: 'eq' as const, value: 'Jazz' }
    expect(withText(null, '', ['album'])).toBeNull()
    expect(withText({ op: 'and', rules: [rule] }, 'blue', ['album', 'artist'])).toEqual({
      op: 'and',
      rules: [
        { op: 'and', rules: [rule] },
        {
          op: 'or',
          rules: [
            { field: 'album', op: 'contains', value: 'blue' },
            { field: 'artist', op: 'contains', value: 'blue' },
          ],
        },
      ],
    })
  })
})
