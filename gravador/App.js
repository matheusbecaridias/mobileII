import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  AudioModule,
  RecordingPresets,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import * as DocumentPicker from 'expo-document-picker';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import {
  createAudioRecord,
  deleteAudioRecord,
  initializeDatabase,
  listAudioRecords,
  updateAudioRecord,
} from './src/database';
import {
  copyImportedAudioToLibrary,
  getTitleFromFileName,
  removeAudioFile,
} from './src/audioStorage';

const COLORS = {
  background: '#E8E2D5',
  paper: '#F6F2E9',
  card: '#FCFAF5',
  ink: '#252A29',
  muted: '#77776F',
  line: '#D3CCBE',
  dark: '#303633',
  darkSoft: '#434A45',
  orange: '#D66A36',
  orangeLight: '#F0D0B9',
  green: '#667D65',
  red: '#B94B3B',
};

const SUGGESTED_CATEGORIES = ['Pessoal', 'Estudos', 'Ideias', 'Trabalho', 'Reuniões'];

export default function App() {
  return (
    <SQLiteProvider databaseName="gravador-classico.db" onInit={initializeDatabase}>
      <VoiceArchiveApp />
    </SQLiteProvider>
  );
}


function VoiceArchiveApp() {
  const db = useSQLiteContext();
  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    directory: 'document',
    isMeteringEnabled: true,
  });
  const recorderState = useAudioRecorderState(recorder, 250);
  const player = useAudioPlayer(null, { updateInterval: 250 });
  const playerStatus = useAudioPlayerStatus(player);

  const [records, setRecords] = useState([]);
  const [screen, setScreen] = useState('library');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('Todas');
  const [activeRecordId, setActiveRecordId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [draft, setDraft] = useState(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [categoryDraft, setCategoryDraft] = useState('Pessoal');
  const [lastError, setLastError] = useState('');
  const [recordingPaused, setRecordingPaused] = useState(false);

  const isRecording = recorderState.isRecording;

  async function refreshRecords() {
    const result = await listAudioRecords(db);
    setRecords(result);
  }

  useEffect(() => {
    refreshRecords().catch((error) => {
      console.error('Falha ao consultar o SQLite:', error);
      setLastError('Não foi possível carregar a biblioteca local.');
    });
  }, [db]);

  useEffect(() => {
    if (playerStatus.didJustFinish) {
      player.pause();
      player.seekTo(0).catch(() => {});
    }
  }, [playerStatus.didJustFinish]);

  const categories = useMemo(() => {
    const values = [...new Set(records.map((item) => item.category).filter(Boolean))];
    return ['Todas', ...values.sort((a, b) => a.localeCompare(b, 'pt-BR'))];
  }, [records]);

  const filteredRecords = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('pt-BR');
    return records.filter((record) => {
      const matchesCategory = categoryFilter === 'Todas' || record.category === categoryFilter;
      const matchesSearch = !query ||
        record.title.toLocaleLowerCase('pt-BR').includes(query) ||
        record.category.toLocaleLowerCase('pt-BR').includes(query);
      return matchesCategory && matchesSearch;
    });
  }, [records, search, categoryFilter]);

  const activeRecord = records.find((item) => item.id === activeRecordId) || null;

  async function ensureMicrophonePermission() {
    const permission = await AudioModule.requestRecordingPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Permissão de microfone necessária',
        'Para gravar uma nota de voz, permita o acesso ao microfone nas configurações do dispositivo.'
      );
      return false;
    }
    return true;
  }

  async function startRecording() {
    if (busy) return;
    if (recordingPaused) {
      try { recorder.record(); setRecordingPaused(false); return; }
      catch (error) { Alert.alert('Falha ao retomar', 'Não foi possível continuar a gravação.'); return; }
    }
    try {
      setLastError('');
      const granted = await ensureMicrophonePermission();
      if (!granted) return;

      if (playerStatus.playing) player.pause();
      setActiveRecordId(null);
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: true,
      });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecordingPaused(false);
    } catch (error) {
      console.error('Erro ao iniciar gravação:', error);
      Alert.alert('Falha na gravação', 'Não foi possível iniciar o microfone. Verifique as permissões e tente novamente.');
    }
  }

  async function stopRecording() {
    try {
      await recorder.stop();
      setRecordingPaused(false);
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
      const uri = recorder.uri;
      if (!uri) {
        Alert.alert('Gravação não encontrada', 'O gravador não retornou o caminho do arquivo.');
        return;
      }
      const now = new Date();
      const timestamp = now.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      setDraft({
        mode: 'new',
        uri,
        source: 'recording',
        duration_seconds: Math.max(0, (recorderState.durationMillis || 0) / 1000),
        mime_type: 'audio/mp4',
      });
      setTitleDraft(`Nota de voz — ${timestamp}`);
      setCategoryDraft('Pessoal');
      setModalVisible(true);
    } catch (error) {
      console.error('Erro ao encerrar gravação:', error);
      Alert.alert('Falha ao salvar', 'Não foi possível finalizar a gravação.');
    }
  }

  async function importAudio() {
    if (busy) return;
    try {
      setBusy(true);
      setLastError('');
      const result = await DocumentPicker.getDocumentAsync({
        type: 'audio/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || !result.assets?.length) return;

      const asset = result.assets[0];
      const permanentUri = await copyImportedAudioToLibrary(asset);
      setDraft({
        mode: 'new',
        uri: permanentUri,
        source: 'imported',
        duration_seconds: null,
        mime_type: asset.mimeType || null,
      });
      setTitleDraft(getTitleFromFileName(asset.name));
      setCategoryDraft('Pessoal');
      setModalVisible(true);
    } catch (error) {
      console.error('Erro ao importar áudio:', error);
      Alert.alert('Falha na importação', 'Não foi possível copiar esse arquivo para a biblioteca do aplicativo.');
    } finally {
      setBusy(false);
    }
  }

  function openEdit(record) {
    setDraft({ mode: 'edit', id: record.id, uri: record.file_uri });
    setTitleDraft(record.title);
    setCategoryDraft(record.category || 'Pessoal');
    setModalVisible(true);
  }

  async function saveDraft() {
    const cleanTitle = titleDraft.trim();
    const cleanCategory = categoryDraft.trim() || 'Pessoal';
    if (!cleanTitle) {
      Alert.alert('Informe um título', 'O registro precisa ter um título para ser salvo.');
      return;
    }
    if (!draft) return;

    try {
      setBusy(true);
      if (draft.mode === 'edit') {
        await updateAudioRecord(db, draft.id, { title: cleanTitle, category: cleanCategory });
      } else {
        await createAudioRecord(db, {
          title: cleanTitle,
          category: cleanCategory,
          file_uri: draft.uri,
          duration_seconds: draft.duration_seconds,
          source: draft.source,
          mime_type: draft.mime_type,
        });
      }
      await refreshRecords();
      setModalVisible(false);
      setDraft(null);
      setScreen('library');
    } catch (error) {
      console.error('Erro ao gravar registro no SQLite:', error);
      Alert.alert('Erro no banco de dados', 'Não foi possível salvar as informações do áudio.');
    } finally {
      setBusy(false);
    }
  }

  async function cancelDraft() {
    const currentDraft = draft;
    setModalVisible(false);
    setDraft(null);
    if (currentDraft?.mode === 'new') {
      try {
        await removeAudioFile(currentDraft.uri);
      } catch (error) {
        console.warn('Não foi possível remover o áudio descartado:', error);
      }
    }
  }

  function confirmDelete(record) {
    Alert.alert(
      'Excluir gravação?',
      `“${record.title}” será removido da biblioteca e o arquivo local será apagado.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Excluir',
          style: 'destructive',
          onPress: async () => {
            try {
              if (activeRecordId === record.id) {
                player.pause();
                setActiveRecordId(null);
              }
              await removeAudioFile(record.file_uri);
              await deleteAudioRecord(db, record.id);
              await refreshRecords();
            } catch (error) {
              console.error('Erro ao excluir registro:', error);
              Alert.alert('Erro', 'Não foi possível excluir esse registro.');
            }
          },
        },
      ]
    );
  }

  async function togglePlayback(record) {
    try {
      if (isRecording) {
        Alert.alert('Gravação em andamento', 'Finalize a gravação antes de reproduzir um arquivo.');
        return;
      }
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
      if (activeRecordId === record.id && playerStatus.playing) {
        player.pause();
        return;
      }
      if (activeRecordId !== record.id) {
        player.replace(record.file_uri);
        setActiveRecordId(record.id);
        player.play();
        return;
      }
      if (playerStatus.didJustFinish || (playerStatus.duration > 0 && playerStatus.currentTime >= playerStatus.duration)) {
        await player.seekTo(0);
      }
      player.play();
    } catch (error) {
      console.error('Erro de reprodução:', error);
      Alert.alert('Não foi possível reproduzir', 'O formato pode não ser compatível ou o arquivo pode ter sido removido.');
    }
  }

  function stopPlayback() {
    player.pause();
    player.seekTo(0).catch(() => {});
  }

  const selectedIndex = Math.max(0, records.findIndex((item) => item.id === activeRecordId));
  const displayedRecord = activeRecord || records[selectedIndex] || records[0] || null;

  async function selectTrack(direction) {
    if (!records.length) return;
    const base = activeRecordId ? records.findIndex((item) => item.id === activeRecordId) : 0;
    const next = (Math.max(0, base) + direction + records.length) % records.length;
    const record = records[next];
    setActiveRecordId(record.id);
    if (playerStatus.playing) {
      try { player.replace(record.file_uri); player.play(); }
      catch (error) { console.warn('Não foi possível avançar a faixa:', error); }
    }
  }

  async function pauseTransport() {
    if (isRecording || recordingPaused) {
      if (recordingPaused) {
        recorder.record();
        setRecordingPaused(false);
      } else {
        recorder.pause();
        setRecordingPaused(true);
      }
      return;
    }
    if (playerStatus.playing) player.pause();
    else if (displayedRecord) await togglePlayback(displayedRecord);
  }

  async function playSelectedTrack() {
    if (isRecording || recordingPaused) {
      Alert.alert('Gravação em andamento', 'Finalize ou pause a gravação antes de reproduzir.');
      return;
    }
    if (displayedRecord) await togglePlayback(displayedRecord);
  }

  const currentTime = activeRecordId ? playerStatus.currentTime || 0 : 0;
  const totalTime = activeRecordId ? playerStatus.duration || activeRecord?.duration_seconds || 0 : 0;
  const progress = totalTime > 0 ? Math.min(100, (currentTime / totalTime) * 100) : 0;

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor="#090A0A" />
      <View style={styles.page}>
        <ScrollView contentContainerStyle={styles.pageContent} showsVerticalScrollIndicator={false}>
          <View style={styles.deckShell}>
            <View style={styles.deckHeader}>
              <View>
                <Text style={styles.brand}>TAPE<Text style={styles.brandAccent}>VOICE</Text></Text>
                <Text style={styles.model}>PORTABLE CASSETTE RECORDER · 01</Text>
              </View>
              <View style={styles.statusPill}>
                <View style={[styles.statusLed, (isRecording || recordingPaused) && styles.statusLedRed]} />
                <Text style={styles.statusText}>{isRecording ? 'REC' : recordingPaused ? 'PAUSE' : playerStatus.playing ? 'PLAY' : 'STOP'}</Text>
              </View>
            </View>

            <View style={styles.speakerPanel}>
              <View style={styles.speakerTopLine}><Text style={styles.speakerBrand}>NATIONAL</Text><Text style={styles.speakerSmall}>STEREO · AUTO LEVEL</Text></View>
              {Array.from({ length: 8 }).map((_, row) => (
                <View key={row} style={styles.speakerRow}>
                  {Array.from({ length: 25 }).map((__, col) => <View key={col} style={styles.speakerHole} />)}
                </View>
              ))}
            </View>

            <View style={styles.metersRow}>
              {[0, 1].map((meter) => (
                <View key={meter} style={styles.meterBox}>
                  <Text style={styles.meterLabel}>{meter === 0 ? 'LEFT' : 'RIGHT'}</Text>
                  <View style={styles.meterScale}><View style={[styles.meterNeedle, { transform: [{ rotate: isRecording ? (meter ? '18deg' : '-14deg') : '-4deg' }] }]} /></View>
                  <Text style={styles.meterMarks}>−20　−10　0　+3</Text>
                </View>
              ))}
            </View>

            <View style={styles.cassetteBay}>
              <View style={styles.bayTop}><Text style={styles.bayText}>TAPE DECK</Text><Text style={styles.bayText}>SIDE A</Text></View>
              <View style={styles.cassette}>
                <View style={styles.cassetteScrew} />
                <Text numberOfLines={1} style={styles.cassetteTitle}>{displayedRecord?.title || (isRecording ? 'GRAVAÇÃO EM CURSO' : 'SEM FITA INSERIDA')}</Text>
                <Text style={styles.cassetteCategory}>{displayedRecord ? `${displayedRecord.category || 'GERAL'}  ·  FAIXA ${String(selectedIndex + 1).padStart(2, '0')} / ${String(records.length).padStart(2, '0')}` : 'INSIRA UMA FITA PARA COMEÇAR'}</Text>
                <View style={styles.reelWindow}>
                  <View style={styles.reel}><View style={styles.reelCore} /><View style={styles.reelSpoke} /></View>
                  <View style={styles.tapeWindow}><View style={[styles.tapeLine, { width: `${Math.max(8, progress)}%` }]} /></View>
                  <View style={styles.reel}><View style={styles.reelCore} /><View style={styles.reelSpoke} /></View>
                </View>
                <View style={styles.cassetteBottom}><Text style={styles.cassetteMicro}>NORMAL POSITION · 60 MIN</Text><Text style={styles.cassetteMicro}>AUDIO CASSETTE</Text></View>
              </View>
              <View style={styles.counterPanel}>
                <Text style={styles.counterMode}>{isRecording ? '● RECORDING' : recordingPaused ? 'Ⅱ PAUSED' : playerStatus.playing ? '▶ PLAYING' : 'READY'}</Text>
                <Text style={styles.counterTime}>{formatTime(isRecording || recordingPaused ? (recorderState.durationMillis || 0) / 1000 : currentTime)}</Text>
                <View style={styles.counterTrack}><View style={[styles.counterProgress, { width: `${isRecording ? Math.max(5, Math.min(100, ((recorderState.metering || -60) + 60) / 60 * 100)) : progress}%` }]} /></View>
                <Text style={styles.counterTotal}>{formatTime(totalTime || displayedRecord?.duration_seconds || 0)}  ·  {records.length} TRACKS</Text>
              </View>
            </View>

            <View style={styles.transportPanel}>
              <TouchableOpacity style={[styles.transportKey, styles.recordKey]} onPress={isRecording ? stopRecording : startRecording} disabled={busy} activeOpacity={0.75}>
                <Text style={[styles.keyIcon, styles.recordIcon]}>{isRecording ? '■' : '●'}</Text><Text style={styles.keyLabel}>{isRecording ? 'SAVE' : 'REC'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.transportKey} onPress={playSelectedTrack} disabled={!records.length || isRecording} activeOpacity={0.75}>
                <Text style={styles.keyIcon}>▶</Text><Text style={styles.keyLabel}>PLAY</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.transportKey} onPress={() => selectTrack(-1)} disabled={!records.length} activeOpacity={0.75}>
                <Text style={styles.keyIcon}>|◀</Text><Text style={styles.keyLabel}>PREV</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.transportKey} onPress={() => { if (isRecording || playerStatus.playing || recordingPaused) { if (isRecording || recordingPaused) stopRecording(); else stopPlayback(); } }} disabled={!isRecording && !playerStatus.playing && !recordingPaused} activeOpacity={0.75}>
                <Text style={styles.keyIcon}>■</Text><Text style={styles.keyLabel}>STOP</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.transportKey} onPress={pauseTransport} disabled={!isRecording && !recordingPaused && !records.length} activeOpacity={0.75}>
                <Text style={styles.keyIcon}>Ⅱ</Text><Text style={styles.keyLabel}>PAUSE</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.transportKey} onPress={() => selectTrack(1)} disabled={!records.length} activeOpacity={0.75}>
                <Text style={styles.keyIcon}>▶|</Text><Text style={styles.keyLabel}>NEXT</Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity style={styles.importStrip} onPress={importAudio} disabled={busy || isRecording}>
              <Text style={styles.importStripText}>＋  IMPORT AUDIO FILE</Text>
              {busy ? <ActivityIndicator color="#D7D2C7" size="small" /> : <Text style={styles.importStripHint}>WAV · MP3 · M4A</Text>}
            </TouchableOpacity>
            <Text style={styles.deckFooter}>ANALOG FEEL. DIGITAL MEMORY.</Text>
          </View>

          <View style={styles.libraryPanel}>
            <View style={styles.libraryHeader}>
              <View><Text style={styles.libraryTitle}>CASSETTE BOX</Text><Text style={styles.librarySub}>YOUR PERSONAL SOUND ARCHIVE</Text></View>
              <Text style={styles.libraryCount}>{String(records.length).padStart(2, '0')} / TRACKS</Text>
            </View>
            <TextInput value={search} onChangeText={setSearch} placeholder="SEARCH CASSETTES..." placeholderTextColor="#777" style={styles.searchField} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryStrip}>
              {categories.map((category) => <TouchableOpacity key={category} onPress={() => setCategoryFilter(category)} style={[styles.categoryChip, categoryFilter === category && styles.categoryChipActive]}><Text style={[styles.categoryChipText, categoryFilter === category && styles.categoryChipTextActive]}>{category.toUpperCase()}</Text></TouchableOpacity>)}
            </ScrollView>
            {filteredRecords.length === 0 ? (
              <View style={styles.emptyBox}><Text style={styles.emptyCassette}>▤</Text><Text style={styles.emptyTitle}>{records.length ? 'NO MATCHING TRACKS' : 'NO CASSETTES YET'}</Text><Text style={styles.emptySub}>Grave uma nota ou importe um áudio para adicionar a primeira fita à coleção.</Text></View>
            ) : filteredRecords.map((record, index) => (
              <View key={record.id} style={[styles.trackRow, activeRecordId === record.id && styles.trackRowActive]}>
                <TouchableOpacity style={styles.trackSelect} onPress={() => { setActiveRecordId(record.id); if (playerStatus.playing) { player.replace(record.file_uri); player.play(); } }}>
                  <View style={styles.miniCassette}><View style={styles.miniReel} /><View style={styles.miniTape} /><View style={styles.miniReel} /></View>
                  <View style={styles.trackText}><Text numberOfLines={1} style={styles.trackName}>{record.title}</Text><Text style={styles.trackMeta}>{(record.category || 'GERAL').toUpperCase()} · {formatDate(record.created_at)} · {record.duration_seconds ? formatTime(record.duration_seconds) : 'AUDIO'}</Text></View>
                </TouchableOpacity>
                <TouchableOpacity style={styles.trackPlay} onPress={() => togglePlayback(record)}><Text style={styles.trackPlayGlyph}>{activeRecordId === record.id && playerStatus.playing ? 'Ⅱ' : '▶'}</Text></TouchableOpacity>
                <TouchableOpacity style={styles.trackMore} onPress={() => openEdit(record)}><Text style={styles.trackMoreText}>✎</Text></TouchableOpacity>
                <TouchableOpacity style={styles.trackMore} onPress={() => confirmDelete(record)}><Text style={[styles.trackMoreText, { color: '#C75B52' }]}>×</Text></TouchableOpacity>
              </View>
            ))}
            {lastError ? <Text style={styles.errorText}>{lastError}</Text> : null}
          </View>
          <Text style={styles.pageFoot}>LOCAL SQLITE ARCHIVE · NO CLOUD SYNC</Text>
        </ScrollView>
      </View>

      <Modal visible={modalVisible} animationType="fade" transparent onRequestClose={cancelDraft}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalBackdrop}>
          <View style={styles.editorModal}>
            <View style={styles.modalTopLine}>
              <Text style={styles.modalEyebrow}>{draft?.mode === 'edit' ? 'EDITAR REGISTRO' : 'NOVO REGISTRO'}</Text>
              <TouchableOpacity onPress={cancelDraft}>
                <Text style={styles.modalClose}>✕</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.modalTitle}>Identifique seu áudio</Text>
            <Text style={styles.fieldLabel}>TÍTULO</Text>
            <TextInput
              value={titleDraft}
              onChangeText={setTitleDraft}
              placeholder="Ex.: Ideia para o projeto"
              placeholderTextColor="#9A958B"
              style={styles.modalInput}
              autoFocus={false}
              maxLength={90}
            />
            <Text style={styles.fieldLabel}>CATEGORIA</Text>
            <TextInput
              value={categoryDraft}
              onChangeText={setCategoryDraft}
              placeholder="Ex.: Estudos"
              placeholderTextColor="#9A958B"
              style={styles.modalInput}
              maxLength={40}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.suggestionRow}>
              {SUGGESTED_CATEGORIES.map((item) => (
                <TouchableOpacity key={item} style={styles.suggestionChip} onPress={() => setCategoryDraft(item)}>
                  <Text style={styles.suggestionText}>{item}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelButton} onPress={cancelDraft} disabled={busy}>
                <Text style={styles.cancelButtonText}>CANCELAR</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveButton} onPress={saveDraft} disabled={busy}>
                {busy ? <ActivityIndicator color="#FFF" /> : <Text style={styles.saveButtonText}>SALVAR ÁUDIO</Text>}
              </TouchableOpacity>
            </View>
            <Text style={styles.modalFootnote}>O arquivo será mantido no armazenamento interno do aplicativo.</Text>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

function RecordCard({ record, index, active, playing, onPlay, onEdit, onDelete }) {
  const date = formatDate(record.created_at);
  const duration = record.duration_seconds ? formatTime(record.duration_seconds) : 'ÁUDIO';
  return (
    <View style={[styles.recordCard, active && styles.recordCardActive]}>
      <View style={styles.recordIndexBox}>
        <Text style={styles.recordIndex}>{String(index + 1).padStart(2, '0')}</Text>
        <View style={styles.recordIndexLine} />
      </View>
      <View style={styles.recordMain}>
        <View style={styles.recordTitleRow}>
          <Text style={styles.recordTitle} numberOfLines={1}>{record.title}</Text>
          {active && <View style={styles.playingDot} />}
        </View>
        <View style={styles.recordMetaRow}>
          <Text style={styles.recordCategory}>{record.category.toUpperCase()}</Text>
          <Text style={styles.recordMetaDot}>·</Text>
          <Text style={styles.recordDate}>{date}</Text>
          <Text style={styles.recordMetaDot}>·</Text>
          <Text style={styles.recordDuration}>{duration}</Text>
        </View>
        <View style={styles.recordActions}>
          <TouchableOpacity onPress={onPlay} style={styles.recordPlayButton}>
            <Text style={styles.recordPlayText}>{playing ? 'Ⅱ PAUSAR' : '▶ OUVIR'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onEdit} style={styles.recordTextAction}>
            <Text style={styles.recordTextActionLabel}>RENOMEAR</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onDelete} style={styles.recordTextAction}>
            <Text style={[styles.recordTextActionLabel, styles.deleteLabel]}>EXCLUIR</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

function formatTime(value) {
  if (value == null || !Number.isFinite(Number(value))) return '00:00';
  const total = Math.max(0, Math.floor(Number(value)));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const hours = Math.floor(minutes / 60);
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatDate(value) {
  if (!value) return 'DATA INDEFINIDA';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'DATA INDEFINIDA';
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: '2-digit' }).replace('.', '').toUpperCase();
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#090A0A' },
  page: { flex: 1, backgroundColor: '#090A0A', alignItems: 'center' },
  pageContent: { width: '100%', maxWidth: 480, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 28 },
  deckShell: { backgroundColor: '#17191A', borderRadius: 28, borderWidth: 5, borderColor: '#343638', padding: 13, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 14, elevation: 8 },
  deckHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 13 },
  brand: { color: '#F1F0E9', fontSize: 22, fontWeight: '900', letterSpacing: 1.8 }, brandAccent: { color: '#C1A16B' },
  model: { color: '#8D9290', fontSize: 7, letterSpacing: 1.5, marginTop: 3, fontWeight: '800' },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#282B2C', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 6 },
  statusLed: { width: 6, height: 6, borderRadius: 4, backgroundColor: '#83A77A' }, statusLedRed: { backgroundColor: '#D84B42' },
  statusText: { color: '#D3D4CE', fontSize: 8, fontWeight: '900', letterSpacing: 1 },
  speakerPanel: { backgroundColor: '#858782', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 3, borderColor: '#4D5150', gap: 5, shadowColor: '#000', shadowOpacity: .5, shadowRadius: 5, elevation: 3 },
  speakerTopLine: { flexDirection: 'row', justifyContent: 'space-between', paddingBottom: 3 }, speakerBrand: { color: '#292D2C', fontSize: 8, fontWeight: '900', letterSpacing: 2 }, speakerSmall: { color: '#3F4341', fontSize: 6, fontWeight: '800' },
  speakerRow: { flexDirection: 'row', justifyContent: 'space-between' }, speakerHole: { width: 5, height: 5, borderRadius: 4, backgroundColor: '#17191A', borderWidth: .5, borderColor: '#555956' },
  metersRow: { flexDirection: 'row', gap: 5, marginTop: 7 }, meterBox: { flex: 1, height: 45, backgroundColor: '#BDBCB3', borderWidth: 2, borderColor: '#555956', paddingHorizontal: 7, paddingTop: 3 }, meterLabel: { color: '#333735', fontSize: 6, fontWeight: '900', textAlign: 'center' }, meterScale: { height: 18, borderBottomWidth: 1, borderColor: '#777', alignItems: 'center', justifyContent: 'flex-end' }, meterNeedle: { width: 2, height: 15, backgroundColor: '#A64A3D', position: 'absolute', bottom: 0 }, meterMarks: { color: '#4B4D49', fontSize: 5, textAlign: 'center', marginTop: 1 },
  cassetteBay: { marginTop: 9, padding: 9, backgroundColor: '#090A0A', borderWidth: 2, borderColor: '#363A39', borderRadius: 7 }, bayTop: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4, paddingBottom: 7 }, bayText: { color: '#9DA19B', fontSize: 7, fontWeight: '900', letterSpacing: 1.5 },
  cassette: { backgroundColor: '#D4D2C9', borderRadius: 7, borderWidth: 2, borderColor: '#777A74', paddingHorizontal: 12, paddingVertical: 10, shadowColor: '#000', shadowOpacity: .35, shadowRadius: 4, elevation: 3 }, cassetteScrew: { width: 5, height: 5, borderRadius: 4, backgroundColor: '#656963', alignSelf: 'flex-end' }, cassetteTitle: { color: '#242725', fontSize: 15, fontWeight: '900', textAlign: 'center', marginTop: 1 }, cassetteCategory: { color: '#575B55', fontSize: 7, fontWeight: '800', letterSpacing: 1, textAlign: 'center', marginTop: 3 },
  reelWindow: { marginTop: 8, backgroundColor: '#252A29', borderRadius: 5, borderWidth: 3, borderColor: '#555A54', height: 55, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 12 }, reel: { width: 36, height: 36, borderRadius: 20, borderWidth: 5, borderColor: '#D4D4CC', backgroundColor: '#555B56', alignItems: 'center', justifyContent: 'center' }, reelCore: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#D9D8CE' }, reelSpoke: { position: 'absolute', width: 2, height: 25, backgroundColor: '#D9D8CE', transform: [{ rotate: '45deg' }] }, tapeWindow: { height: 8, width: '38%', backgroundColor: '#151817', borderRadius: 4, overflow: 'hidden', justifyContent: 'center' }, tapeLine: { height: 3, backgroundColor: '#C1A16B' }, cassetteBottom: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 7 }, cassetteMicro: { color: '#575B55', fontSize: 6, fontWeight: '900', letterSpacing: .7 },
  counterPanel: { marginTop: 8, backgroundColor: '#050909', borderRadius: 5, borderWidth: 1, borderColor: '#4C514D', paddingHorizontal: 10, paddingVertical: 7 }, counterMode: { color: '#D45A4F', fontSize: 7, fontWeight: '900', letterSpacing: 1.4 }, counterTime: { color: '#B9D3B5', fontSize: 25, fontWeight: '700', fontVariant: ['tabular-nums'], letterSpacing: 3, textAlign: 'center', marginVertical: 1 }, counterTrack: { height: 3, backgroundColor: '#202B27', borderRadius: 3, overflow: 'hidden' }, counterProgress: { height: 3, backgroundColor: '#A8C58D' }, counterTotal: { color: '#79857B', fontSize: 6, textAlign: 'right', marginTop: 4, letterSpacing: 1 },
  transportPanel: { flexDirection: 'row', gap: 4, marginTop: 12, backgroundColor: '#242727', borderRadius: 8, borderWidth: 2, borderColor: '#4C504D', padding: 5 }, transportKey: { flex: 1, minWidth: 0, height: 62, backgroundColor: '#C6C5BB', borderRadius: 3, borderWidth: 1, borderColor: '#777B74', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: .25, shadowRadius: 2, elevation: 2 }, recordKey: { backgroundColor: '#A53B34' }, keyIcon: { color: '#343936', fontSize: 20, fontWeight: '900' }, recordIcon: { color: '#F4E9DE' }, keyLabel: { color: '#343936', fontSize: 6, fontWeight: '900', letterSpacing: .5, marginTop: 4 },
  importStrip: { marginTop: 9, backgroundColor: '#292D2B', borderWidth: 1, borderColor: '#555B56', borderRadius: 4, paddingHorizontal: 10, paddingVertical: 9, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, importStripText: { color: '#D7D2C7', fontSize: 8, fontWeight: '900', letterSpacing: 1.1 }, importStripHint: { color: '#818780', fontSize: 6, fontWeight: '800' }, deckFooter: { color: '#767B75', fontSize: 7, fontWeight: '900', textAlign: 'center', letterSpacing: 1.7, marginTop: 12 },
  libraryPanel: { marginTop: 13, backgroundColor: '#17191A', borderWidth: 2, borderColor: '#343638', borderRadius: 14, padding: 12 }, libraryHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }, libraryTitle: { color: '#F0EEE6', fontSize: 13, fontWeight: '900', letterSpacing: 1.5 }, librarySub: { color: '#777E78', fontSize: 6, fontWeight: '800', letterSpacing: 1.2, marginTop: 3 }, libraryCount: { color: '#A5AA9F', fontSize: 7, fontWeight: '900' },
  searchField: { backgroundColor: '#090B0A', borderWidth: 1, borderColor: '#454A46', borderRadius: 4, paddingHorizontal: 10, paddingVertical: 8, color: '#E8E6DE', fontSize: 10 }, categoryStrip: { gap: 5, paddingVertical: 8 }, categoryChip: { borderWidth: 1, borderColor: '#4A504B', paddingHorizontal: 8, paddingVertical: 5, borderRadius: 3 }, categoryChipActive: { backgroundColor: '#C5C3B8', borderColor: '#C5C3B8' }, categoryChipText: { color: '#9BA198', fontSize: 7, fontWeight: '900' }, categoryChipTextActive: { color: '#252927' },
  trackRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#242827', borderWidth: 1, borderColor: '#424844', borderRadius: 5, padding: 7, marginTop: 6, gap: 7 }, trackRowActive: { borderColor: '#B6A16F', backgroundColor: '#30332E' }, trackSelect: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0, gap: 8 }, miniCassette: { width: 39, height: 25, backgroundColor: '#C9C7BD', borderRadius: 3, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', borderWidth: 1, borderColor: '#85877F' }, miniReel: { width: 8, height: 8, borderRadius: 5, borderWidth: 2, borderColor: '#444A45' }, miniTape: { width: 9, height: 2, backgroundColor: '#8B6547' }, trackText: { flex: 1, minWidth: 0 }, trackName: { color: '#ECEAE2', fontSize: 10, fontWeight: '800' }, trackMeta: { color: '#929990', fontSize: 6, marginTop: 3, letterSpacing: .3 }, trackPlay: { width: 27, height: 27, borderRadius: 3, backgroundColor: '#C5C3B8', alignItems: 'center', justifyContent: 'center' }, trackPlayGlyph: { color: '#292E2B', fontSize: 12, fontWeight: '900' }, trackMore: { width: 22, alignItems: 'center', justifyContent: 'center' }, trackMoreText: { color: '#C7C8BF', fontSize: 16, fontWeight: '900' },
  emptyBox: { borderWidth: 1, borderStyle: 'dashed', borderColor: '#505650', borderRadius: 6, padding: 18, alignItems: 'center', marginTop: 5 }, emptyCassette: { color: '#777F77', fontSize: 26 }, emptyTitle: { color: '#D9D8D0', fontSize: 10, fontWeight: '900', marginTop: 7, letterSpacing: 1 }, emptySub: { color: '#929990', fontSize: 9, textAlign: 'center', lineHeight: 15, marginTop: 5 }, pageFoot: { color: '#606761', textAlign: 'center', fontSize: 6, letterSpacing: 1.4, marginTop: 12 }, errorText: { color: '#E17B70', fontSize: 10, marginTop: 10, textAlign: 'center' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,.78)', justifyContent: 'center', paddingHorizontal: 18 }, editorModal: { backgroundColor: '#E5E2D8', borderRadius: 8, padding: 18, borderWidth: 1, borderColor: '#777A73' }, modalTopLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, modalEyebrow: { color: '#A3453D', fontSize: 9, fontWeight: '900', letterSpacing: 1.6 }, modalClose: { color: '#555B55', fontSize: 18, paddingHorizontal: 3 }, modalTitle: { color: '#242927', fontSize: 19, fontWeight: '900', marginTop: 8, marginBottom: 18 }, fieldLabel: { color: '#666C65', fontSize: 8, fontWeight: '900', letterSpacing: 1.2, marginBottom: 6, marginTop: 5 }, modalInput: { backgroundColor: '#F8F7F1', borderWidth: 1, borderColor: '#B9B8AE', borderRadius: 4, paddingHorizontal: 11, paddingVertical: 10, fontSize: 13, color: '#252A27', marginBottom: 12 }, suggestionRow: { gap: 6, paddingVertical: 3 }, suggestionChip: { backgroundColor: '#D7D5CB', borderWidth: 1, borderColor: '#B9B8AE', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 3 }, suggestionText: { color: '#505650', fontSize: 9, fontWeight: '700' }, modalActions: { flexDirection: 'row', gap: 8, marginTop: 19 }, cancelButton: { flex: 1, borderWidth: 1, borderColor: '#B9B8AE', borderRadius: 4, paddingVertical: 12, alignItems: 'center' }, cancelButtonText: { color: '#60665F', fontSize: 9, fontWeight: '900', letterSpacing: 1 }, saveButton: { flex: 1.4, backgroundColor: '#292F2B', borderRadius: 4, paddingVertical: 12, alignItems: 'center', justifyContent: 'center' }, saveButtonText: { color: '#FFF8ED', fontSize: 9, fontWeight: '900', letterSpacing: 1 }, modalFootnote: { color: '#777B72', fontSize: 8, textAlign: 'center', marginTop: 12 },
});
