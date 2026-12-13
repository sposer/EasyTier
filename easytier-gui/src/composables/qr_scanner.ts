import jsQR from 'jsqr'

function readQr(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number, limit: number) {
  const scale = Math.min(1, limit / Math.max(width, height))
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(source, 0, 0, w, h)
  return jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data
}

export async function readQrImage(file: File) {
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    const result = readQr(document.createElement('canvas'), image, image.naturalWidth, image.naturalHeight, 2048)
    if (!result)
      throw new Error('noCode')
    return result
  }
  finally {
    URL.revokeObjectURL(image.src)
  }
}

// Return cleanup synchronously so closing during the OS permission prompt is safe.
export function scanCamera(video: HTMLVideoElement, decoded: (text: string) => void, unavailable: () => void) {
  const canvas = document.createElement('canvas')
  let stopped = false
  let timer: number | undefined
  let stream: MediaStream | undefined

  function stop() {
    stopped = true
    window.clearTimeout(timer)
    stream?.getTracks().forEach(track => track.stop())
    stream = undefined
    video.srcObject = null
  }

  function fail() {
    if (stopped)
      return
    stop()
    unavailable()
  }

  function scan() {
    if (stopped)
      return
    try {
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const code = readQr(canvas, video, video.videoWidth, video.videoHeight, 800)
        if (code) {
          stop()
          decoded(code)
          return
        }
      }
      timer = window.setTimeout(scan, 150)
    }
    catch {
      fail()
    }
  }

  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
    if (stopped) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    stream.getVideoTracks().forEach(track => track.addEventListener('ended', fail, { once: true }))
    video.srcObject = stream
    await video.play()
    scan()
  }
  start().catch(fail)
  return stop
}
