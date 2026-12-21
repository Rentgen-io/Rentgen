import { ipcMain } from 'electron';
import WebSocket from 'ws';

let ws: WebSocket | null = null;

export function registerWssHandlers(): void {
  ipcMain.on('wss-connect', (event, { url, headers }) => {
    const sender = event.sender;
    const emit = (message: object) => {
      if (!sender.isDestroyed()) sender.send('wss-event', message);
    };
    ws?.close();
    ws = null;

    // Invalid URLs or headers can fail synchronously, before any WebSocket events.
    try {
      const connection = new WebSocket(url, { headers });
      ws = connection;
      connection.on('open', () => {
        if (ws === connection) emit({ type: 'open', data: url });
      });
      connection.on('message', (data) => {
        if (ws === connection) emit({ type: 'message', data: data.toString() });
      });
      connection.on('error', (error) => {
        if (ws === connection) emit({ type: 'error', error: String(error) });
      });
      connection.on('close', () => {
        if (ws !== connection) return;
        ws = null;
        emit({ type: 'close', data: url });
      });
    } catch (error) {
      emit({ type: 'error', error: String(error) });
      emit({ type: 'close', data: url });
    }
  });

  ipcMain.on('wss-disconnect', () => ws?.close());
  ipcMain.on('wss-send', (_, message) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(message);
  });
}
