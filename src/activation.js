const code = document.getElementById('code');
const gemini = document.getElementById('gemini');
const deepgram = document.getElementById('deepgram');
const button = document.getElementById('activate');
const status = document.getElementById('status');

button.addEventListener('click', async () => {
  if (!gemini.value.trim() || !deepgram.value.trim()) {
    status.textContent = 'Gemini and Deepgram API keys are required.';
    return;
  }
  button.disabled = true;
  status.textContent = 'Activating...';
  const result = await window.finterLicense.activate(code.value, gemini.value.trim(), deepgram.value.trim());
  if (result.valid) {
    status.textContent = 'Activation successful.';
  } else {
    status.textContent = result.error || result.reason || 'Activation failed.';
  }
  button.disabled = false;
});
