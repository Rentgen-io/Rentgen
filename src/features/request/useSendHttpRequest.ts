import { abortRequest, sendEditorRequest } from 'src/services/sendEditorRequest';

const sendHttpRequest = () => sendEditorRequest();

export function useSendHttpRequest() {
  return { abortRequest, sendHttpRequest };
}
