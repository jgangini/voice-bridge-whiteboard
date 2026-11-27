# Arquitectura

Voice Bridge Whiteboard compone el vídeo de la cámara y el diagrama en una ventana. OBS puede capturar esa ventana y publicarla como una cámara que Zoom lee.

![Arquitectura de Whiteboard, desde la cámara y el micrófono hasta OBS y Zoom](assets/arquitectura.png)

Sigue la ruta verde para el vídeo. Las otras flechas muestran el dictado, la planificación y el estado del lienzo.

## Componentes

| Componente | Responsabilidad |
| --- | --- |
| [React y TypeScript](../desktop/ui/src/Whiteboard.tsx) | Presentan el vídeo, dibujan el diagrama y aplican las interacciones del ratón, la mano o el dictado. |
| [MediaPipe](../desktop/ui/src/HandCamera.tsx) | Estima los puntos de la mano en el equipo. La detección de caras ayuda a descartar falsos positivos sobre el rostro. |
| [Vite local](../desktop/ui/previewProjectServer.ts) o [Tauri](../desktop/ui/src-tauri/src/bridge.rs) | Intermedian las operaciones con credenciales y proveedores. El modo Vite es para uso local, con verificación de origen y sin CORS. |
| [Soniox](../desktop/ui/src/boardSpeech.ts) | Transcribe el audio del micrófono cuando el asistente está activo. El cliente usa un token temporal de sesión. |
| [OpenAI](../desktop/ui/src-tauri/src/board_assist.rs) | Recibe solicitudes de diseño que necesitan planificación. El editor usa el catálogo y las reglas locales para ordenar y aplicar cambios. |
| [OBS y Zoom](tutorial.md#presentar-en-zoom-con-obs) | OBS captura la ventana y expone la composición mediante OBS Virtual Camera. Zoom elige esa salida como fuente de vídeo. |

## Datos y estado

El historial, la memoria y el lienzo comparten el [formato del diagrama](../desktop/ui/src/boardDocument.ts). Este conserva objetos, trazos, grupos y conexiones para que el asistente pueda interpretar tanto las ediciones manuales como las órdenes de voz.

- Los fotogramas usados para reconocer las manos se procesan localmente. OBS y Zoom pueden recibir la imagen compuesta cuando eliges presentar.
- Mientras la transcripción está activa, el audio del micrófono se envía a Soniox. Las solicitudes de diseño a OpenAI pueden incluir el texto de la orden y un resumen del diagrama y de su memoria. El audio y el vídeo siguen rutas distintas.
- En Windows, Voice Bridge protege ambas claves con DPAPI en el perfil del usuario. El historial de actividad guarda hasta 30 registros en el almacenamiento local del navegador, con almacenamiento de sesión como alternativa. Los registros pueden incluir frases y contexto del diagrama. **Clear history** borra ese registro. En la vista de desarrollo, el borrador y su memoria se guardan en el almacenamiento de sesión de la pestaña.
- La traducción bidireccional de las reuniones pertenece a [Voice Bridge](https://github.com/jgangini/voice-bridge). La pizarra funciona de forma independiente.
