;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.workspace.pending-template
  "Places the template a file was created from on the dashboard, once the
  file is open. A team template is pasted straight away; an Ostrae
  template is built by Kin, so this connects Kin to the file first."
  (:require
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace :as dw]
   [app.main.data.workspace.mcp :as mcp]
   [app.main.data.workspace.templates :as dwtm]
   [app.main.refs :as refs]
   [app.main.store :as st]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def ^:private pending-ref
  (l/derived :pending-template st/state))

(def ^:private connect-timeout-ms
  "How long to wait for Kin to connect before leaving it to the person."
  45000)

(defn next-step
  "What to do now for the template `pending` in the open file `file-id`,
  given the Kin MCP state: :wait, :paste, :connect, :place, :no-kin or
  :timeout (Kin didn't connect in time)."
  [pending file-id mcp-state waited-ms]
  (let [{:keys [enabled token-valid connection-status connection-requested]} mcp-state]
    (cond
      (not= file-id (:file-id pending))  :wait
      (= :team (:kind pending))          :paste
      (not (and enabled token-valid))    :no-kin
      (= "connected" connection-status)  :place
      (> waited-ms connect-timeout-ms)   :timeout
      (not connection-requested)         :connect
      :else                              :wait)))

(mf/defc pending-template*
  [{:keys [file-id]}]
  (let [pending   (mf/deref pending-ref)
        mcp-state (mf/deref refs/mcp)
        started*  (mf/use-ref nil)
        placing*  (mf/use-ref false)
        tick*     (mf/use-state 0)]

    ;; Re-checks now and then while waiting for Kin, so the timeout fires
    ;; even if its state doesn't change.
    (mf/with-effect [pending]
      (when pending
        (let [interval (js/setInterval #(swap! tick* inc) 3000)]
          #(js/clearInterval interval))))

    (mf/with-effect [pending file-id mcp-state @tick*]
      (when (and pending (not (mf/ref-val placing*)))
        (when (nil? (mf/ref-val started*))
          (mf/set-ref-val! started* (js/Date.now)))
        (let [waited (- (js/Date.now) (mf/ref-val started*))]
          (case (next-step pending file-id mcp-state waited)
            :wait    nil
            :connect (st/emit! (mcp/connect-mcp))

            :paste
            (do
              (mf/set-ref-val! placing* true)
              (st/emit! (dwtm/clear-pending-template)
                        (dwtm/use-team-template (:id pending)))
              (js/setTimeout #(st/emit! dw/zoom-to-fit-all) 800))

            :place
            (do
              (mf/set-ref-val! placing* true)
              (st/emit! (dwtm/clear-pending-template)
                        (ntf/info "Kin is building your template…"))
              (-> (dwtm/place-builtin-template (:id pending)
                                               (:token mcp-state)
                                               (:session-id mcp-state))
                  (.then (fn [error]
                           (mf/set-ref-val! placing* false)
                           (st/emit! (if error
                                       (ntf/error error)
                                       (ntf/success "Your template is ready to edit.")))))))

            :no-kin
            (st/emit! (dwtm/clear-pending-template)
                      (ntf/warn (str "Ostrae templates are built by Kin. Create a Kin MCP key in "
                                     "Settings › Integrations, then pick the template from the AI tab.")))

            :timeout
            (st/emit! (dwtm/clear-pending-template)
                      (ntf/warn (str "Kin didn't connect to this file. Connect it from the AI tab "
                                     "and pick the template there.")))))))

    nil))
