/** Under md, anchored popovers and menus become bottom sheets (DESIGN.md 3): full width, at the
 * bottom of the screen, sliding up. The content carries `data-phone-sheet`; index.css moves its
 * popper wrapper to the bottom edge. It starts with a grip and a × (PopoverTop). transition-none: the
 * slide's duration would also ease its height and place as the on-screen keyboard opens. */
export const PHONE_SHEET =
  'max-md:transition-none max-md:w-full max-md:min-w-0 max-md:max-w-none max-md:max-h-[calc(80dvh-var(--keyboard,0px))] max-md:overflow-y-auto max-md:rounded-t-2xl max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:shadow-none max-md:pt-0 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-md:data-[state=open]:animate-in max-md:data-[state=open]:slide-in-from-bottom max-md:data-[state=open]:duration-400 max-md:data-[state=open]:ease-(--ease-out-cubic) max-md:data-[state=closed]:animate-out max-md:data-[state=closed]:slide-out-to-bottom max-md:data-[state=closed]:duration-200 max-md:data-[state=closed]:ease-in'
