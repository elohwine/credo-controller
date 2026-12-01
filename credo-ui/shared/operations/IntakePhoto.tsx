import { useEffect, useState } from 'react'
import { Image, Paper } from '@mantine/core'
import { IconFileText, IconPhoto } from '@tabler/icons-react'

/**
 * A picture on a job step. An emailed photo is fetched when the step is shown.
 * A purchase order stays a file icon.
 */
export function IntakePhoto({
  src,
  photo,
  record,
  intakeFile,
  load,
  alt,
  w,
  h,
  mah,
  fit = 'cover',
}: {
  src?: string
  photo?: boolean
  record?: boolean
  intakeFile?: { intakeId: string; attachmentId: string }
  load?: (file: { intakeId: string; attachmentId: string }) => Promise<string | undefined>
  alt: string
  w?: number
  h?: number
  mah?: number | string
  fit?: 'cover' | 'contain'
}) {
  const [loaded, setLoaded] = useState(src)
  useEffect(() => {
    setLoaded(src)
  }, [src])
  useEffect(() => {
    if (src || !photo || !intakeFile || !load) return
    let live = true
    void load(intakeFile)
      .then((got) => {
        if (live && got) setLoaded(got)
      })
      .catch(() => {
        /* the file icon stays, and Open file still works */
      })
    return () => {
      live = false
    }
    // The attachment id is the stable key. A new function each render must not fetch again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, photo, intakeFile?.intakeId, intakeFile?.attachmentId])

  if (loaded && !record) {
    return <Image src={loaded} w={w} h={h} mah={mah} radius="sm" fit={fit} alt={alt} />
  }
  return (
    <Paper
      withBorder
      radius="sm"
      w={w || 48}
      h={h || 48}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      {photo ? <IconPhoto size={20} /> : <IconFileText size={20} />}
    </Paper>
  )
}
