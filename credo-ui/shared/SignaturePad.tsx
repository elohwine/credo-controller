import { forwardRef, useImperativeHandle, useRef, type PointerEvent } from 'react'

export interface SignaturePadHandle {
  /** The drawing as a PNG data URL, or null when nothing has been drawn. */
  dataUrl: () => string | null
  clear: () => void
}

const WIDTH = 600
const HEIGHT = 200

/**
 * The box someone signs in with a finger or a mouse, on the phone and the website. Used for the
 * store signature on a job sheet and for signing staff documents. The server checks the result
 * with `checkedSignature` (src/config/signature.ts).
 */
export const SignaturePad = forwardRef<SignaturePadHandle, { height?: number; label?: string }>(function SignaturePad(
  { height = 140, label = 'Sign here' },
  ref,
) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const drawn = useRef(false)

  useImperativeHandle(ref, () => ({
    dataUrl: () => (drawn.current && canvas.current ? canvas.current.toDataURL('image/png') : null),
    clear: () => {
      canvas.current?.getContext('2d')?.clearRect(0, 0, WIDTH, HEIGHT)
      drawn.current = false
    },
  }))

  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const box = canvas.current?.getBoundingClientRect()
    if (!box || !canvas.current) return null
    return { x: ((event.clientX - box.left) / box.width) * WIDTH, y: ((event.clientY - box.top) / box.height) * HEIGHT }
  }

  return (
    <canvas
      ref={canvas}
      width={WIDTH}
      height={HEIGHT}
      aria-label={label}
      style={{
        width: '100%',
        height,
        touchAction: 'none',
        borderRadius: 12,
        border: '1px solid var(--mantine-color-default-border)',
        background: 'var(--mantine-color-body)',
      }}
      onPointerDown={(event) => {
        drawing.current = true
        const at = point(event)
        const node = canvas.current
        const pen = node?.getContext('2d')
        if (!at || !pen || !node) return
        pen.strokeStyle = getComputedStyle(node).color || '#222'
        pen.lineWidth = 2
        pen.beginPath()
        pen.moveTo(at.x, at.y)
      }}
      onPointerMove={(event) => {
        if (!drawing.current) return
        const at = point(event)
        const pen = canvas.current?.getContext('2d')
        if (!at || !pen) return
        pen.lineTo(at.x, at.y)
        pen.stroke()
        drawn.current = true
      }}
      onPointerUp={() => {
        drawing.current = false
      }}
    />
  )
})
