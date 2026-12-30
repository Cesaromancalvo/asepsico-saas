/** Identificador para `aria-describedby` del botón «Entrar»: así también se oye al llegar a él. */
export const LOGIN_WAIT_HINT_ID = 'login-wait-hint';

/**
 * Aviso de la espera por fallos seguidos (15 minutos en la API, en los dos inicios de sesión).
 * Fijo a propósito: si saliera solo tras fallar, daría pistas de si la cuenta existe.
 */
export default function LoginWaitHint() {
  return <p id={LOGIN_WAIT_HINT_ID} className="login-wait-hint">Si has fallado varias veces, espera 15 minutos y vuelve a probar.</p>;
}
