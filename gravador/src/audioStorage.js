import * as FileSystem from 'expo-file-system/legacy';

const AUDIO_FOLDER = 'voice-archive/';

export async function copyImportedAudioToLibrary(asset) {
  if (!FileSystem.documentDirectory) {
    throw new Error('O diretório interno de documentos não está disponível neste dispositivo.');
  }

  const folderUri = `${FileSystem.documentDirectory}${AUDIO_FOLDER}`;
  const folderInfo = await FileSystem.getInfoAsync(folderUri);
  if (!folderInfo.exists) {
    await FileSystem.makeDirectoryAsync(folderUri, { intermediates: true });
  }

  const originalName = asset.name || 'audio-importado';
  const extensionMatch = originalName.match(/\.[a-z0-9]{1,8}$/i);
  const extension = extensionMatch ? extensionMatch[0].toLowerCase() : '.m4a';
  const safeId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const destination = `${folderUri}${safeId}${extension}`;

  await FileSystem.copyAsync({ from: asset.uri, to: destination });
  return destination;
}

export async function removeAudioFile(uri) {
  if (!uri || !uri.startsWith('file://')) return;
  const info = await FileSystem.getInfoAsync(uri);
  if (info.exists) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  }
}

export function getTitleFromFileName(name = '') {
  return name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Áudio importado';
}
