/** Handing a generated file (Excel, PDF) to the person: a download on the web, the share / save sheet in the Android app. */

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = typeof reader.result === 'string' ? reader.result : '';
      resolve(s.includes(',') ? s.split(',')[1] : s);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/** For a part of the app loaded on demand. Online, a failure means a new version replaced the file this page asks for. */
export const loadPart = <T,>(part: Promise<T>): Promise<T> => part.catch(e => {
  throw navigator.onLine === false ? e : new Error('A new version is ready. Refresh the page, then export again.');
});

/** Android app: "Save to Files / Drive / WhatsApp" sheet. Throws when the installed APK was built without the two plugins. */
export async function shareNatively(blob: Blob, filename: string): Promise<void> {
  const base64 = await blobToBase64(blob);
  const { Filesystem, Directory } = await loadPart(import('@capacitor/filesystem'));
  const { Share } = await loadPart(import('@capacitor/share'));
  const written = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
  try { await Share.share({ title: filename, url: written.uri }); }
  catch (e: any) { if (!/cancel/i.test(e?.message ?? '')) throw e; }   // closing the sheet is not an error
}

/** A blob link downloads in every browser but does nothing in the app's WebView, so the app shares the file instead. */
export async function saveFile(blob: Blob, filename: string, native: boolean): Promise<void> {
  if (native) {
    try { return await shareNatively(blob, filename); }
    catch (e: any) {
      console.warn('[saveFile]', e);
      if (e?.code === 'UNIMPLEMENTED') throw new Error('This app version cannot save files. Update the app, or export from the website.');
      if (/ENOSPC|no space/i.test(e?.message ?? '')) throw new Error('There is no space left on this device. Delete some files, then export again.');
      throw e;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);   // some browsers start the download after click() returns
}
