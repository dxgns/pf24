# PF24 Overlay

Extensión Chromium Manifest V3 para mostrar herramientas PF24 en una capa flotante sobre la pestaña activa.

## Desarrollo

```bash
cd extension
npm install
npm run build
```

## Instalación local

1. Ejecuta `npm run build`.
2. Abre `chrome://extensions`.
3. Activa el modo desarrollador.
4. Selecciona **Cargar extensión sin empaquetar** y elige `extension/dist`.

La extensión se activa manualmente desde el botón de la barra del navegador. El overlay se monta en un Shadow DOM para aislar sus estilos de la página anfitriona y su posición/preferencias se guardan localmente.

## Estado

La base de Manifest V3, el popup y el overlay movible están implementados. La autenticación PF24 y las fuentes de datos de tráfico, ATIS, planes de vuelo y controladores requieren una fase de integración con las APIs existentes y pruebas de sesión/CORS. No se solicitan ni almacenan contraseñas.

## Actualizaciones

El popup consulta `extension/update.json` al abrirse. Si detecta una versión superior, muestra un acceso a las compilaciones de GitHub Actions. Descarga el artefacto **PF24-Overlay**, reemplaza el contenido de la carpeta instalada y pulsa **Recargar** en `chrome://extensions`. Chrome no permite que una extensión cargada manualmente sustituya sus propios archivos.

Para publicar una versión nueva, incrementa la versión en `public/manifest.json`, `src/popup/main.tsx` y `update.json`; el workflow genera el artefacto con el nombre estable **PF24-Overlay**.


## PF24 data bridge (0.1.7)

The extension reads the authenticated, read-only Scope bootstrap through a PF24 tab that is already signed in. The PF24 content script makes a same-origin request to `/api/extension/scope`; no Discord credentials or session cookies are copied into extension storage. Open `pf24.lat` and sign in before requesting live Scope data. The radar viewport remains transparent so the underlying Project Flight tracker can be used.


## PF24 account authorization

The extension does not read or export Discord credentials. Select **Iniciar sesión con PF24** to open `https://pf24.lat/overlay/authorize`. PF24 requires its normal Discord login and an ATC-enabled account before granting access. The consent endpoint issues a signed, HttpOnly, Secure, SameSite=Lax browser grant bound to the authenticated Discord account. The grant expires after 90 days and can be revoked from the same PF24 page.

The extension communicates with the authenticated PF24 tab through `pf24-bridge.js`; API requests are same-origin and require both the current PF24 session and the explicit overlay grant. Traffic assume/free/contact and ATIS publish/delete are handled by authenticated PF24 endpoints. No Discord access token or Supabase service-role key is stored in the extension.
