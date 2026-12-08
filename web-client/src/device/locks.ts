// The journal's append lock (design 5.4, the Web row): a Web Lock held for each append to the
// journal and while the device key is made (J1, J6). Every tab, worker and the service worker uses
// this one name, so it is one lock for the whole device.
export const appendLock = 'fortymm-journal-append'

// The journal's sync lock (design 5.4, the Web row): a second Web Lock, held for the whole of each
// sync cycle (J2). Every tab, worker and the service worker uses this one name. A cycle takes it
// only if it is free.
export const syncLock = 'fortymm-journal-sync'
