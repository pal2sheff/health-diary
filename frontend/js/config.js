// Настройки интерфейса.
// mode: "server"   — собственный сервер FastAPI (backend/app.py);
//       "supabase" — общая база в Supabase, интерфейс на GitHub Pages
//                    (адрес и публичный ключ подставляются при публикации из переменных репозитория);
//       "demo"     — демонстрационная версия без сервера: данные только в этом браузере.
window.APP_CONFIG = {
  mode: "server",
  apiBase: "",
  supabaseUrl: "",
  supabaseKey: ""
};
