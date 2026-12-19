import jsQR from 'jsqr'

// Loaded only after the user taps Scan. No network APIs, DOM or frame storage.
declare global {
  interface Window {
    readCampusQR?:(image:ImageData)=>string|undefined
  }
}

window.readCampusQR=image=>jsQR(image.data,image.width,image.height,{inversionAttempts:'dontInvert'})?.data