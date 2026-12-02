# Cómo funciona Minigit

## La idea

Tienes el mismo proyecto en varias cuentas (por ejemplo, GitHub y GitLab) y quieres que estén siempre iguales sin tener que subirlo a mano a cada sitio.

Minigit se pone en medio, en tu propio ordenador:

```text
tu carpeta  --git push-->  Minigit  --replica-->  GitHub
                                    --replica-->  GitLab
                                    --replica-->  Codeberg...
```

Cada proyecto de Minigit es un repositorio git guardado en tu equipo con una copia en cada cuenta. Tu carpeta de trabajo tiene como `origin` a Minigit: haces `git commit` y `git push` como siempre, y Minigit se encarga del resto.

No hay ningún servidor intermedio en internet: Minigit se ejecuta en tu equipo y solo habla con tus propias cuentas.

## Qué pasa al hacer push

1. Tu `git push` llega a Minigit. Antes de aceptarlo, Minigit comprueba que el proyecto no está archivado ni ocupado (por ejemplo, en mitad de su primera copia). Si lo está, el push se rechaza con un mensaje que explica por qué.
2. Minigit guarda el cambio y lo envía a todas las cuentas del proyecto a la vez.
3. El resultado sale en la propia salida de tu `git push`: qué cuentas lo han recibido y cuáles no.

Cada rama de cada proyecto queda en uno de estos estados:

| Estado | Qué significa | Qué hace Minigit |
| --- | --- | --- |
| Al día | Todas las cuentas tienen lo mismo | Nada |
| Pendiente | Alguna cuenta no respondió (sin conexión, servicio caído, token caducado) | Lo reintenta solo cada minuto hasta que llega |
| Cambios distintos | Alguna cuenta tiene commits que no están en las demás | No sobrescribe nada: te enseña las diferencias y eliges qué versión vale |

## La puesta al día

Además de reaccionar a cada push, Minigit da una vuelta periódica:

- **Cada minuto**: reintenta lo pendiente y replica cualquier cosa que haya llegado a Minigit sin replicarse todavía. Esto va primero, para que tus push nunca esperen detrás de las consultas a los servicios.
- **Cada 10 minutos**: pregunta a cada servicio si alguien ha cambiado algo directamente allí (por ejemplo, un merge en la web de GitHub). Si es un avance normal, lo trae y lo copia a las demás cuentas. Si choca con lo que hay en otra cuenta, lo marca como *cambios distintos*.

Con Minigit cerrado no se replica nada, pero tampoco se pierde nada: al volver a abrirlo se pone al día solo.

## Lo que Minigit nunca hace

- **No reescribe historia**: no acepta push forzados. Si una cuenta tiene cambios distintos, te pregunta en lugar de elegir por ti.
- **No borra nada sin preguntarte**: borrar una rama o una etiqueta enseña antes qué se va a borrar y dónde, y borrar un repositorio en los servicios pide además tu clave para borrar.
- **No toca tus carpetas sin que lo pidas**: conectar una carpeta a Minigit solo cambia su `origin`, y el anterior se guarda con el nombre `plataforma`.

## Proyectos archivados

Un proyecto archivado es de solo lectura en sus servicios. Minigit lo sabe y rechaza el push con un mensaje que te dice cómo desarchivarlo, en lugar de dejar que falle a medias en cada cuenta. Al pasar a Minigit un repositorio archivado, sus copias en las demás cuentas quedan también archivadas.

## Pasar un proyecto a Minigit

Cuando pasas a Minigit un repositorio que solo está en una cuenta:

1. Minigit crea el repositorio en tus otras cuentas, con el mismo nombre, la misma visibilidad y la misma descripción. Si ya existe uno con ese nombre, usa ese.
2. Copia todo el contenido: todas las ramas y todas las etiquetas.
3. Desde ese momento, mantiene iguales todas las copias.

El original no se toca. Con muchos repositorios a la vez, lo hace en segundo plano, de uno en uno, y puedes seguir usando la app mientras tanto.

## Borrar un repositorio en todas partes

*Borrar*, en Inicio, borra de verdad:

- **Un proyecto de Minigit**: lo borra en cada cuenta, una detrás de otra, y al final en Minigit. Si una cuenta falla (por ejemplo, porque al token le falta permiso), se para ahí: lo ya borrado queda borrado y el proyecto sigue en Minigit para que puedas repetirlo cuando lo arregles. Al repetir, lo que ya no estaba cuenta como hecho.
- **Un repositorio suelto** (que solo está en una cuenta y es tuyo): lo borra en esa cuenta.

Siempre pide tu *clave para borrar*, que pones una vez en Ajustes. De la clave solo se guarda una huella cifrada, así que nadie puede leerla, y tras cinco intentos con una clave equivocada no deja probar durante cinco minutos. Las carpetas de tu ordenador nunca se borran.

En GitHub el borrado es inmediato y definitivo. En gitlab.com el proyecto se puede recuperar durante 30 días desde la web de GitLab.

## Actualizaciones

Al arrancar, y después una vez al día, Minigit mira si hay una versión nueva publicada. Si la hay, te avisa junto al reloj y dentro de la app con un botón *Actualizar*. Al pulsarlo, descarga la versión nueva, comprueba que su huella SHA-256 es la publicada y se reinstala sola. Si la huella no coincide, no instala nada.

## Qué guarda y dónde

Todo está en `%LOCALAPPDATA%\Minigit`:

| Qué | Para qué |
| --- | --- |
| `repos` | Un repositorio git por proyecto |
| `minigit.db` | Los proyectos, el estado de cada rama y la actividad |
| `secrets` | Tus tokens, cifrados con la protección de datos de Windows |
| `delete-key.json` | La huella de tu clave para borrar (nunca la clave) |
| `work-folder.json` | Tu carpeta de trabajo |
| `minigit.log` | El registro, por si algo falla |

La app en sí se instala en `%LOCALAPPDATA%\Programs\Minigit`.

## Seguridad

- Minigit solo escucha en tu propio equipo (127.0.0.1), y su ventana entra con un código de un solo uso.
- Cada token se usa solo con su servicio. Para descargar un repositorio privado se le pasa a git solo durante esa descarga y nunca queda escrito en la carpeta.
- Las respuestas de los servicios nunca se siguen a otra dirección, para que el token no pueda acabar en otro sitio.
- Lo único que Minigit consulta por su cuenta, aparte de tus servicios, es si hay una versión nueva.

## Cómo está hecho

Minigit está escrito en TypeScript sobre Node.js y se distribuye como un único `.exe`. El código sigue una arquitectura hexagonal:

- **Dominio**: las reglas (qué es un proyecto, una rama, un estado). No depende de nada.
- **Casos de uso**: lo que la app sabe hacer (replicar un push, pasar un proyecto a Minigit, borrar en todas partes...). Solo conocen interfaces, nunca un servicio concreto.
- **Adaptadores**: git, el almacenamiento, la interfaz web y un conector por cada servicio (GitHub, GitLab, Forgejo). Añadir un servicio nuevo es añadir un conector.

Una prueba de arquitectura falla si alguna capa usa algo que no debe, y la interfaz no nombra ningún servicio: los nombres llegan de los conectores.
