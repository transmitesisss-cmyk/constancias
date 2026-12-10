# ISSS · Atención al Usuario — Beta 1

Aplicación web estática para GitHub Pages con Firebase Authentication (Google) y Cloud Firestore.

## Incluye
- Inicio de sesión con Google y autorización por correo/centro.
- Directorio central de personas compartido entre centros.
- Constancias separadas por centro.
- Alerta de constancias previas de la misma persona, centro y fecha; muestra observaciones.
- Hora de salida sugerida: hora actual + 10 minutos, editable.
- Historial del centro e impresión desde el navegador.
- Administración de motivos compartidos y personal por centro.

## 1. Configurar Firebase
El proyecto ya está configurado en `js/firebase.js` para `constancias-2990a`.

En Firebase Console:
1. Authentication → Método de acceso → habilitar Google.
2. Authentication → Configuración → Dominios autorizados: agregar el dominio `transmitesisss-cmyk.github.io` después de publicar.
3. Firestore → Reglas: publicar el contenido de `firestore.rules`.

## 2. Crear el primer centro
En Firestore, crea manualmente un documento:
- Colección: `centros`
- ID del documento: correo exacto en minúsculas, por ejemplo `hospitalhmqisss@gmail.com`
- Campos:
  - `centroId` (string): `HMQ`
  - `nombre` (string): `Hospital Médico Quirúrgico`
  - `activo` (boolean): `true`

Agrega otros centros con el mismo patrón y un `centroId` único.

## 3. Crear administrador
1. Inicia sesión una vez con el correo que será administrador.
2. En Authentication → Usuarios, copia el UID.
3. En Firestore crea `usuarios/{UID}` con:
   - `rol` (string): `admin`
   - `activo` (boolean): `true`

El rol admin es el permiso real para administrar motivos, personal y centros. La clave/PIN escrita en el navegador no sustituye reglas de seguridad; no se incluye un PIN compartido inseguro en JavaScript.

## 4. Motivos y personal
Todos los usuarios autorizados pueden abrir Administración y agregar motivos y personal. Solo un usuario con rol admin puede desactivar registros. El personal se administra por centro.
Los motivos iniciales deben cargarse desde el catálogo validado por el área; la lista es administrable y no se inventan los textos que no se alcanzan a leer en las capturas.

## 5. Publicar en GitHub Pages
1. Sube todos los archivos y carpetas a la raíz de la rama `main`.
2. GitHub → Settings → Pages.
3. En Build and deployment, selecciona `Deploy from a branch`.
4. Branch `main`, folder `/ (root)`, Save.
5. Espera la URL de Pages y agrégala a Firebase Authentication → Authorized domains.

## 6. Índices Firestore
Si Firestore muestra un error de índice al ejecutar una consulta, abre el enlace que Firebase incluye en el error y crea el índice sugerido. Las consultas principales combinan:
- `personal`: centroId + activo + nombre
- `motivos`: activo + nombre
- `constancias`: centroId + personaKey + fecha + creadoEn
- `constancias`: centroId + fecha + creadoEn

## Importante antes de usar datos reales
Esta es una Beta inicial. No ingreses datos reales de pacientes/cotizantes hasta que el administrador del ISSS revise las reglas, los permisos, el formato oficial de la constancia, la política de privacidad y la autorización institucional. La API key web de Firebase no es un secreto; la protección depende de Authentication y Firestore Rules. No uses esta aplicación para decisiones clínicas.
