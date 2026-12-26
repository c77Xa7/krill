import { AssistantPanel } from '@/features/assistant/assistant-panel'
import { PageHeader } from '@/features/browse/parts'

/** The assistant on its own page, for screens without the context panel. */
export function AssistantPage() {
  return (
    <>
      <PageHeader title="Assistant" />
      {/* Phones scroll the document; here the page fits between the top and bottom bars instead,
          so only the conversation scrolls and the message box stays in view. */}
      <div className="flex min-h-0 flex-1 flex-col p-6 max-lg:h-[calc(100dvh-var(--safe-top)-var(--http-h,0px)-var(--phone-top,0px)-var(--phone-bottom,0px))] max-lg:flex-none max-lg:px-4 max-lg:py-4">
        <AssistantPanel />
      </div>
    </>
  )
}
