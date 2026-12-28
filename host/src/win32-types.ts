// The DWM struct layouts, kept apart from win32.ts so they can be checked on any OS (koffi types need no DLL).
import koffi from 'koffi';

export const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
// dwmapi.h declares DWM_THUMBNAIL_PROPERTIES under #pragma pack(push, 1): 4 + 16 + 16 + 1 + 4 + 4 = 45 bytes.
export const PROPS = koffi.pack('DWM_THUMBNAIL_PROPERTIES', {
  dwFlags: 'uint32', rcDestination: RECT, rcSource: RECT, opacity: 'uint8', fVisible: 'int', fSourceClientAreaOnly: 'int',
});
export const PROPS_SIZE = 45;
