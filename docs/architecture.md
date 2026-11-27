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
- En Windows, Whiteboard protege las claves de Soniox y OpenAI con DPAPI en el perfil del usuario.
- Las pestañas normales del mismo origen comparten hasta 30 entradas de actividad. Cada entrada puede incluir la frase dictada y el contexto del diagrama. **Clear history** borra el historial compartido, incluso para las pestañas que ya estaban abiertas. Si el navegador bloquea el almacenamiento local, el historial solo está disponible en la sesión de la pestaña. El borrador y su memoria también pertenecen a la pestaña. Al restaurarlo, la aplicación descarta los grupos dañados y conserva los válidos.
- En las demos de desarrollo (`?scenario=empty` y `?scenario=error`), el historial, el idioma de dictado, el modelo y el esfuerzo de razonamiento se mantienen en memoria hasta recargar. El enlace **Open saved settings** abre el perfil habitual.
- La traducción bidireccional de las reuniones pertenece a [Voice Bridge](https://github.com/jgangini/voice-bridge). La pizarra funciona de forma independiente.
