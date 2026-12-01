import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge, Button, Drawer, Group, Loader, Stack, Text, TextInput } from '@mantine/core'

import { reserveFileTab, showFileInTab } from '../fileData'
import { STAFF_DOCUMENT_TYPE_LABELS, readableDate, type OperationsApi, type StaffDocument } from '../operations/operationsApi'
import { Row } from '../operations/OperationsRegisters'
import { SignaturePad, type SignaturePadHandle } from '../SignaturePad'

type Surface = 'portal' | 'phone'
type Notify = (message: string, tone: 'success' | 'error' | 'info') => void

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

/**
 * The signed-in person's contract, policies and certificates from their organisations. A "To sign"
 * card in the inbox opens this with `focusId`; they read the file and sign in the box. Without
 * `orgTenantId` (personal app) the list covers every organisation they work for.
 */
export function MyDocuments({
  api,
  orgTenantId,
  surface,
  focusId,
  defaultName,
  notify,
}: {
  api: OperationsApi | null
  orgTenantId?: string
  surface: Surface
  focusId?: string
  defaultName?: string
  notify: Notify
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [docs, setDocs] = useState<StaffDocument[] | null>(null)
  const [signing, setSigning] = useState<StaffDocument | null>(null)
  const [name, setName] = useState(defaultName || '')
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const pad = useRef<SignaturePadHandle>(null)

  const load = useCallback(() => {
    api
      ?.myDocuments(orgTenantId)
      .then((list) => {
        setDocs(list)
        const focus = focusId ? list.find((doc) => doc.id === focusId) : undefined
        if (focus && focus.requiresSignature && !focus.signedAt) setSigning(focus)
      })
      .catch((error) => {
        setDocs([])
        notify(message(error), 'error')
      })
  }, [api, orgTenantId, focusId, notify])
  useEffect(load, [load])
  useEffect(() => setName((current) => current || defaultName || ''), [defaultName])

  const open = async (doc: StaffDocument) => {
    const tab = reserveFileTab()
    try {
      if (api) showFileInTab(tab, await api.myDocumentFile(doc.id, doc.orgTenantId || orgTenantId))
      else tab?.close()
      setOpened(true)
    } catch (error) {
      try {
        tab?.close()
      } catch {
        /* a blocked tab cannot be closed */
      }
      notify(message(error), 'error')
    }
  }

  const sign = async () => {
    if (!api || !signing) return
    const imageDataUrl = pad.current?.dataUrl()
    if (!name.trim()) return notify('Write your name.', 'info')
    if (!imageDataUrl) return notify('Sign in the box first.', 'info')
    setBusy(true)
    try {
      await api.signMyDocument(signing.id, { signerName: name.trim(), imageDataUrl }, signing.orgTenantId || orgTenantId)
      notify('Signed. Your organisation can see it.', 'success')
      setSigning(null)
      setOpened(false)
      load()
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (!docs) return <Loader size="sm" />
  const toSign = docs.filter((doc) => doc.requiresSignature && !doc.signedAt)
  return (
    <Stack gap="sm">
      {docs.length === 0 && <Text size="sm" c="dimmed">Nothing from your organisation yet.</Text>}
      {toSign.length > 0 && (
        <Text size="sm" fw={500}>
          {toSign.length === 1 ? '1 document to sign' : `${toSign.length} documents to sign`}
        </Text>
      )}
      {[...toSign, ...docs.filter((doc) => !toSign.includes(doc))].map((doc) => (
        <Row
          key={doc.id}
          surface={surface}
          title={doc.title}
          detail={[doc.orgName, STAFF_DOCUMENT_TYPE_LABELS[doc.docType], readableDate(doc.createdAt)].filter(Boolean).join(' · ')}
          trailing={
            doc.requiresSignature ? (
              doc.signedAt ? (
                <Badge variant="light" color="success">Signed</Badge>
              ) : (
                <Badge variant="light" color="warning">To sign</Badge>
              )
            ) : (
              <Badge variant="light" color="gray">To read</Badge>
            )
          }
          onClick={() => {
            if (doc.requiresSignature && !doc.signedAt) {
              setOpened(false)
              setSigning(doc)
            } else void open(doc)
          }}
        />
      ))}

      <Drawer
        opened={signing !== null}
        onClose={() => setSigning(null)}
        position={surface === 'phone' ? 'bottom' : 'right'}
        size={surface === 'phone' ? 'auto' : 'md'}
        radius={surface === 'phone' ? 'lg' : 0}
        styles={surface === 'phone' ? { content: { borderRadius: '16px 16px 0 0', maxHeight: '92dvh' } } : undefined}
        title={signing?.title || 'Sign'}
      >
        {signing && (
          <Stack gap="sm" pb="md">
            <Text size="sm">Open the document and read it. Then sign below to say you have.</Text>
            <Button size={size} radius="xl" variant="light" onClick={() => void open(signing)}>
              Open the document
            </Button>
            {opened && (
              <>
                <TextInput size={size} label="Your name" value={name} onChange={(event) => setName(event.currentTarget.value)} />
                <SignaturePad ref={pad} label="Your signature" />
                <Group justify="flex-end">
                  <Button size={size} radius="xl" variant="default" onClick={() => pad.current?.clear()}>
                    Clear
                  </Button>
                  <Button size={size} radius="xl" loading={busy} onClick={() => void sign()}>
                    Sign
                  </Button>
                </Group>
              </>
            )}
          </Stack>
        )}
      </Drawer>
    </Stack>
  )
}
