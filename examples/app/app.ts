const main = document.querySelector('main');
const updates = document.getElementById('updates');
const details = document.querySelector('nav a');
const events = document.getElementById('events');
const messages = document.getElementById('socket');
const ping = document.getElementById('ping');
const fragment = document.getElementById('fragment');
if (!main || !updates || !details || !events || !messages || !ping || !fragment)
  throw new Error('The app document is incomplete.');

let tick = 0;
let timer = 0;

const render = () => {
  const route = location.pathname === '/details' ? 'details' : 'review';
  const template = document.getElementById(route);
  if (!(template instanceof HTMLTemplateElement)) return;
  main.replaceChildren(template.content.cloneNode(true));
  main.firstElementChild?.setAttribute('data-tick', String(++tick));
};

const resume = () => {
  updates.textContent = 'Pause updates';
  timer = window.setInterval(render, 1000);
};

updates.addEventListener('click', () => {
  if (!timer) {
    resume();
  } else {
    clearInterval(timer);
    timer = 0;
    updates.textContent = 'Resume updates';
  }
});

details.addEventListener('click', (event) => {
  event.preventDefault();
  history.pushState(null, '', details.getAttribute('href'));
  render();
});

addEventListener('popstate', render);
render();
resume();

const stream = new EventSource('/events');
stream.onmessage = ({ data }) => {
  events.textContent = String(data);
};

const socketUrl = new URL('/socket', location.href);
socketUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const socket = new WebSocket(socketUrl);
socket.onopen = () => socket.send('connected');
socket.onmessage = ({ data }) => {
  messages.textContent = String(data);
};
ping.addEventListener('click', () => socket.send('ping'));

fetch('/fragment')
  .then((response) => response.text())
  .then((html) => {
    fragment.innerHTML = html;
  });
