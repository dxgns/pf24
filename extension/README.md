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
