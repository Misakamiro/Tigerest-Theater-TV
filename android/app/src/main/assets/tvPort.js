if (!window.tigerestNative) {
    const pending = [];
    let port;
    window.tigerestNative = {postMessage(text) { if (port) port.postMessage(text); else pending.push(text); }};
    function connect(event) {
        if (event.data !== 'Tigerest.Port' || event.source || !event.ports[0]) return;
        window.removeEventListener('message', connect);
        port = event.ports[0];
        port.onmessage = event => window.tigerestNative.onmessage(event);
        pending.splice(0).forEach(text => port.postMessage(text));
    }
    window.addEventListener('message', connect);
}
