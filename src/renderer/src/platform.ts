// Desktop or phone app. The phone's bridge says 'phone'; the desktop's preload says nothing,
// so everything on the desktop stays exactly as it was.
export const IS_PHONE = typeof window !== 'undefined' && window.shop?.platform === 'phone';
