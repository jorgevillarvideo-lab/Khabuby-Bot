require('dotenv').config();
const express = require('express');
const axios   = require('axios');
const fs      = require('fs');
const path    = require('path');
const { responderIA, obtenerResumen, marcarComentarioGuardado } = require('./ai');

const app = express();
app.use(express.json());

const COMENTARIOS_FILE = path.join(__dirname, 'comentarios.json');

function cargarComentarios() {
    if (!fs.existsSync(COMENTARIOS_FILE)) return [];
    return JSON.parse(fs.readFileSync(COMENTARIOS_FILE, 'utf8'));
}

function guardarComentario(datos) {
    var lista = cargarComentarios();
    lista.push(Object.assign({}, datos, {
        fecha: new Date().toLocaleDateString('es-AR'),
        hora: new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }),
        estado: 'pendiente'
    }));
    fs.writeFileSync(COMENTARIOS_FILE, JSON.stringify(lista, null, 2));
}

function extraerTitulo(mensaje) {
    var match = mensaje.match(/[""](.+?)[""]/);
    return match ? match[1] : null;
}

function tituloASlug(titulo) {
    return titulo.toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s-]/g, '')
        .trim().replace(/\s+/g, '-');
}

async function enviarMensaje(telefono, texto) {
    try {
        await axios.post(
            'https://graph.facebook.com/v18.0/' + process.env.WA_PHONE_NUMBER_ID + '/messages',
            {
                messaging_product: 'whatsapp',
                to: telefono,
                type: 'text',
                text: { body: texto }
            },
            {
                headers: {
                    'Authorization': 'Bearer ' + process.env.WA_TOKEN,
                    'Content-Type': 'application/json'
                }
            }
        );
        console.log('-> Enviado a ' + telefono + ': ' + texto.slice(0, 60));
    } catch (error) {
        console.error('Error WA:', error.response ? JSON.stringify(error.response.data) : error.message);
    }
}

const estadoConv = new Map();

// ── Verificación del webhook ──────────────────────────────────────────
app.get('/webhook', function(req, res) {
    var mode      = req.query['hub.mode'];
    var token     = req.query['hub.verify_token'];
    var challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
        console.log('Webhook verificado OK');
        res.status(200).send(challenge);
    } else {
        res.sendStatus(403);
    }
});

// ── Recibir mensajes ──────────────────────────────────────────────────
app.post('/webhook', async function(req, res) {
    res.sendStatus(200);
    try {
        var body = req.body;
        if (!body || !body.entry) return;
        var changes = body.entry[0].changes[0].value;
        if (!changes.messages) return;

        var mensaje   = changes.messages[0];
        var telefono  = mensaje.from;
        var texto     = mensaje.text ? mensaje.text.body.trim() : '';
        var contacto  = changes.contacts && changes.contacts[0] ? changes.contacts[0].profile.name : '';

        if (!texto) return;
        console.log('<- Recibido de ' + telefono + ' (' + contacto + '): ' + texto);

        var estado = estadoConv.get(telefono);
        var tituloRelato = estado ? estado.titulo : null;
        var tituloDetectado = extraerTitulo(texto);

        if (tituloDetectado && !tituloRelato) {
            tituloRelato = tituloDetectado;
            estadoConv.set(telefono, {
                titulo:  tituloRelato,
                slug:    tituloASlug(tituloRelato),
                nombre:  contacto,
                guardado: false
            });
            console.log('   Relato detectado: "' + tituloRelato + '"');
        }

        var resultado = await responderIA(telefono, texto, tituloRelato);
        await enviarMensaje(telefono, resultado.texto);

        estado = estadoConv.get(telefono);
        if (resultado.listo && estado && !estado.guardado) {
            var resumen = obtenerResumen(telefono);
            if (resumen && estado.titulo) {
                guardarComentario({
                    telefono:   telefono.slice(0, -4) + '****',
                    nombre:     estado.nombre || contacto,
                    relato:     estado.titulo,
                    slug:       estado.slug,
                    comentario: resumen
                });
                estadoConv.set(telefono, Object.assign({}, estado, { guardado: true }));
                marcarComentarioGuardado(telefono);
                var tituloFinal = estado.titulo;
                setTimeout(async function() {
                    await enviarMensaje(
                        telefono,
                        'Tu opinion sobre "' + tituloFinal + '" quedo guardada. Jorge la va a leer. Dale, dale play.'
                    );
                }, 2000);
            }
        }

    } catch (error) {
        console.error('Error procesando mensaje:', error.message);
    }
});

// ── Comentarios aprobados para el blog ───────────────────────────────
app.get('/comentarios/:slug', function(req, res) {
    var lista = cargarComentarios();
    var filtrados = lista.filter(function(c) {
        return c.slug === req.params.slug && c.estado === 'aprobado';
    });
    res.json({ slug: req.params.slug, comentarios: filtrados });
});

// ── Panel admin — ver todos los comentarios ──────────────────────────
app.get('/admin/comentarios', function(req, res) {
    res.json(cargarComentarios());
});

// ── Aprobar comentario ────────────────────────────────────────────────
app.post('/admin/aprobar/:index', function(req, res) {
    var lista = cargarComentarios();
    var idx = parseInt(req.params.index);
    if (lista[idx]) {
        lista[idx].estado = 'aprobado';
        fs.writeFileSync(COMENTARIOS_FILE, JSON.stringify(lista, null, 2));
        res.json({ ok: true, comentario: lista[idx] });
    } else {
        res.status(404).json({ error: 'Comentario no encontrado' });
    }
});

// ── Health check ─────────────────────────────────────────────────────
app.get('/', function(req, res) {
    res.json({ status: 'ok', servicio: 'Khabuby Bot — Farlonga', version: '2.0.0' });
});

var PORT = process.env.PORT || 3000;
app.listen(PORT, function() {
    console.log('');
    console.log('╔═══════════════════════════════════════╗');
    console.log('║   Khabuby Bot — Farlonga v2.0.0       ║');
    console.log('║   Puerto: ' + PORT + '                         ║');
    console.log('║   Webhook: /webhook                   ║');
    console.log('║   Comentarios: /comentarios/:slug     ║');
    console.log('║   Admin: /admin/comentarios           ║');
    console.log('╚═══════════════════════════════════════╝');
    console.log('');
});
