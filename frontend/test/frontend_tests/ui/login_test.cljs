;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.login-test
  "The login buttons show that a login is running and reject further
  clicks until it fails. The documents come from jsdom since the runner
  has no DOM."
  (:require
   ["jsdom" :refer [JSDOM]]
   ["react-dom" :as rd]
   ["react-dom/client" :as rdc]
   [app.config :as cf]
   [app.main.data.auth :as da]
   [app.main.store :as st]
   [app.main.ui.auth.login :as login]
   [app.util.i18n :refer [tr]]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.mock :as mock]
   [rumext.v2 :as mf]))

(def ^:private credentials
  {:email "foo@example.com" :password "loremipsum"})

(defn- next-immediate
  "Resolves after the tasks React's scheduler queued with `setImmediate`
  so far have run."
  []
  (js/Promise. (fn [resolve] (js/setImmediate resolve))))

(defn- ^:async with-component
  "Mounts `component` with `props`, awaits `f` called with its container
  and the jsdom window, then unmounts it.

  react-dom reads the global `window` and `document` while it renders and
  handles events, so the jsdom ones stay installed until the root is
  unmounted and the scheduler has run."
  [component props f]
  (let [window    (.-window (JSDOM. "<!doctype html><div id=\"root\"></div>"
                                    #js {:url "https://ostrae.example/"}))
        document  (.-document window)
        container (.getElementById document "root")
        root      (rdc/createRoot container)
        prev-win  (.-window js/globalThis)
        prev-doc  (.-document js/globalThis)]
    (set! (.-window js/globalThis) window)
    (set! (.-document js/globalThis) document)
    ;; react-dom loaded without a document, so it uses its old IE fallback
    ;; for change events, which calls these two on focus.
    (let [prototype (.. window -HTMLInputElement -prototype)]
      (set! (.-attachEvent ^js prototype) (fn [_ _]))
      (set! (.-detachEvent ^js prototype) (fn [_ _])))
    (try
      (rd/flushSync #(.render root (mf/element component props)))
      (await (next-immediate))
      (await (f container window))
      (rd/flushSync #(.unmount root))
      (await (next-immediate))
      (finally
        (set! (.-window js/globalThis) prev-win)
        (set! (.-document js/globalThis) prev-doc)))))

(defn- submit-button
  [container]
  (.querySelector container "[data-testid=login-submit]"))

(defn- submit-form
  [container window]
  (let [form (.querySelector container "form")]
    (rd/flushSync
     #(.dispatchEvent form (new (.-Event window) "submit"
                                #js {:bubbles true :cancelable true})))))

(defn- ^:async with-login-dialog
  "Mounts the login dialog with valid credentials. Calls `f` with the
  container, the window and an atom with the params of each login."
  [f]
  (let [logins (atom [])]
    (await
     (mock/with-mocks*
       {cf/flags (conj cf/flags :login-with-password)
        da/login (mock/stub (fn [params] (swap! logins conj params) ::login))
        st/emit! (mock/stub (fn [& _] nil))}
       (await (with-component login/login-dialog*
                #js {:params credentials}
                (fn [container window]
                  (f container window logins))))))))

(t/deftest ^:async login-button-is-ready-before-the-login
  (await
   (with-login-dialog
     (fn [container _window _logins]
       (let [button (submit-button container)]
         (t/is (false? (.-disabled button)))
         (t/is (= (tr "labels.continue") (.-textContent button))))))))

(t/deftest ^:async login-button-shows-the-login-in-progress
  (await
   (with-login-dialog
     (fn [container window logins]
       (submit-form container window)
       (let [button (submit-button container)]
         (t/is (= 1 (count @logins)))
         (t/is (true? (.-disabled button)))
         (t/is (= "true" (.getAttribute button "aria-busy")))
         (t/is (some? (.querySelector button "svg")))
         (t/is (.includes (.-textContent button) (tr "auth.logging-in"))))))))

(t/deftest ^:async login-button-is-ready-again-after-an-error
  (await
   (with-login-dialog
     (fn [container window logins]
       (submit-form container window)
       (let [on-error (-> @logins first meta :on-error)]
         (rd/flushSync #(on-error (ex-info "wrong" {:type :validation
                                                    :code :wrong-credentials}))))
       (let [button (submit-button container)]
         (t/is (false? (.-disabled button)))
         (t/is (= (tr "labels.continue") (.-textContent button)))
         (t/is (.includes (.-textContent container)
                          (tr "errors.wrong-credentials"))))))))

(t/deftest ^:async login-button-is-ready-again-when-the-page-is-restored
  ;; The browser can restore the page as it was when the user comes back
  ;; from the SSO provider.
  (await
   (with-login-dialog
     (fn [container window _logins]
       (submit-form container window)
       (rd/flushSync
        #(.dispatchEvent window (new (.-Event window) "pageshow")))
       (t/is (false? (.-disabled (submit-button container))))))))

(defn- ^:async with-sso-buttons
  "Mounts the OIDC and Google buttons with `pending`. Calls `f` with the
  buttons and an atom with the params of each SSO login."
  [pending f]
  (let [logins  (atom [])
        changes (atom [])]
    (await
     (mock/with-mocks*
       {cf/flags          (conj cf/flags :login-with-oidc :login-with-google)
        da/login-with-sso (mock/stub (fn [params] (swap! logins conj params) ::login))
        st/emit!          (mock/stub (fn [& _] nil))}
       (await (with-component login/sso-buttons*
                #js {:params {}
                     :pending pending
                     :onPendingChange #(swap! changes conj %)}
                (fn [container _window]
                  (let [[google oidc] (array-seq (.querySelectorAll container "a"))]
                    (f {:google google :oidc oidc} logins changes)))))))))

(t/deftest ^:async sso-button-starts-a-login
  (await
   (with-sso-buttons nil
     (fn [{:keys [oidc]} logins changes]
       (rd/flushSync #(.click oidc))
       (t/is (= ["oidc"] (map :provider @logins)))
       (t/is (= ["oidc"] @changes))
       ((-> @logins first meta :on-error) (ex-info "failed" {}))
       (t/is (= ["oidc" nil] @changes))))))

(t/deftest ^:async sso-buttons-are-disabled-during-a-login
  (await
   (with-sso-buttons "oidc"
     (fn [{:keys [google oidc]} logins _changes]
       (rd/flushSync #(.click oidc))
       (rd/flushSync #(.click google))
       (t/is (= [] @logins))
       (t/is (= "true" (.getAttribute oidc "aria-disabled")))
       (t/is (= "true" (.getAttribute google "aria-disabled")))
       (t/is (= "true" (.getAttribute oidc "aria-busy")))
       (t/is (nil? (.getAttribute google "aria-busy")))
       (t/is (.includes (.-textContent oidc) (tr "auth.logging-in")))
       (t/is (not (.includes (.-textContent google) (tr "auth.logging-in"))))))))
