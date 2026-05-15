const axios = require('axios');
const fs    = require('fs');
const path  = require('path');

// ── Cargar el system prompt desde archivo ─────────────────────────────
const SYSTEM_PROMPT = fs.readFileSync(
    path.join(__dirname, 'system-prompt.txt'), 'utf8'
);

// ── Historial de conversaciones en memoria ────────────────────────────
const conversaciones = new Map();

// Limpiar conversaciones inactivas después de 24hs
setInterval(() => {
    const ahora = Date.now();
    for (const [tel, conv] of conversaciones.entries()) {
        if (ahora - conv.ultimaActividad > 24 * 60 * 60 * 1000) {
            conversaciones.delete(tel);
        }
    }
}, 60 * 60 * 1000);

function obtenerConversacion(telefono) {
    if (!conversaciones.has(telefono)) {
        conversaciones.set(telefono, {
            mensajes: [],
            ultimaActividad: Date.now(),
            intercambios: 0,
            comentarioGuardado: false
        });
    }
    return conversaciones.get(telefono);
}

async function responderIA(telefono, mensajeUsuario, tituloRelato) {
    const conv = obtenerConversacion(telefono);
    conv.ultimaActividad = Date.now();

    let mensajeConContexto = mensajeUsuario;
    if (conv.mensajes.length === 0 && tituloRelato) {
        mensajeConContexto = '[El lector acaba de leer el relato "' + tituloRelato + '" del blog Khabuby] ' + mensajeUsuario;
    }

    conv.mensajes.push({ role: 'user', content: mensajeConContexto });

    try {
        const response = await axios.post(
            'https://api.groq.com/openai/v1/chat/completions',
            {
                model: 'llama-3.3-70b-versatile',
                messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    ...conv.mensajes
                ],
                max_tokens: 250,
                temperature: 0.85
            },
            {
                headers: {
                    'Authorization': 'Bearer ' + process.env.GROQ_API_KEY,
                    'Content-Type': 'application/json'
                }
            }
        );

        const respuesta = response.data.choices[0].message.content;

        conv.mensajes.push({ role: 'assistant', content: respuesta });
        conv.intercambios++;

        if (conv.mensajes.length > 12) {
            conv.mensajes = conv.mensajes.slice(-12);
        }

        return {
            texto: respuesta,
            intercambios: conv.intercambios,
            listo: conv.intercambios >= 4
        };

    } catch (error) {
        console.error('Error Groq:', error.response ? error.response.data : error.message);
        return {
            texto: 'Uy, tuve un problemita tecnico. Escribime de nuevo che.',
            intercambios: conv.intercambios,
            listo: false
        };
    }
}

function obtenerResumen(telefono) {
    const conv = conversaciones.get(telefono);
    if (!conv) return null;
    return conv.mensajes
        .filter(function(m) { return m.role === 'user'; })
        .map(function(m) { return m.content.replace(/^\[El lector acaba de leer.*?\]\s*/, ''); })
        .join(' | ');
}

function marcarComentarioGuardado(telefono) {
    const conv = conversaciones.get(telefono);
    if (conv) conv.comentarioGuardado = true;
}

module.exports = { responderIA, obtenerResumen, marcarComentarioGuardado };
