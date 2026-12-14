;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.workspace.sidebar.ai-panel
  "Kin, Taskclan's intelligence, in the workspace left sidebar.

  A person describes a change and Kin makes it in the open file. Each turn is
  a POST to the MCP server's `/kin/chat`, which streams back what Kin is doing
  (server-sent events) while it works through the Kin MCP tools. The tools
  reach this file through the Kin MCP connection, so the panel needs that
  connection to be on, and uses its token to say who is asking."
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.uri :as u]
   [app.config :as cf]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.mcp :as mcp]
   [app.main.refs :as refs]
   [app.main.router :as rt]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.workspace.sidebar.template-gallery :refer [template-gallery*]]
   [app.util.dom :as dom]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(def ^:private kin-uri
  (-> cf/public-uri u/ensure-path-slash (u/join "mcp/kin/") str))

;; What people most often start from a template: each kind with the sizes it usually
;; comes in, in Ostrae units (96 per inch), and how to name a piece of that size.
;; The first size is the default.
(def formats
  [{:id "flyer" :label "Flyer" :icon i/document
    :sizes [["A5" 559 794 "an A5 flyer"]
            ["A4" 794 1123 "an A4 flyer"]
            ["US Letter" 816 1056 "a US Letter flyer"]
            ["Square" 1080 1080 "a square flyer"]]}
   {:id "banner" :label "Banner" :icon i/img
    :sizes [["Web" 1200 628 "a web banner"]
            ["Wide hero" 1920 600 "a wide hero banner"]
            ["LinkedIn" 1584 396 "a LinkedIn banner"]
            ["Leaderboard" 728 90 "a leaderboard banner"]
            ["Roll-up" 850 2000 "a roll-up banner"]]}
   {:id "invitation" :label "Invitation" :icon i/crown
    :sizes [["5 × 7 in" 480 672 "a 5 × 7 in invitation"]
            ["Square" 576 576 "a square invitation"]
            ["DL" 416 832 "a DL invitation"]
            ["Story" 1080 1920 "a story-size invitation"]]}
   {:id "stationery" :label "Stationery" :icon i/pencil
    :sizes [["Business card" 336 192 "a business card"]
            ["Letterhead" 794 1123 "an A4 letterhead"]
            ["Envelope" 832 416 "a DL envelope"]]}])

(defn format-prompt
  "The start of a message asking Kin for a piece of `kind` in the named size (the kind's
  usual size when it has no such size); the person finishes it with what the piece is for."
  [kind size-name]
  (let [sizes        (:sizes (some #(when (= kind (:id %)) %) formats))
        [_ w h piece] (or (some #(when (= size-name (first %)) %) sizes) (first sizes))]
    (str "Design " piece " (" w " × " h ") for ")))

(def ^:private suggestions
  [[i/document "Design an A5 flyer for a Saturday farmers market, 8am–1pm at Riverside Park"]
   [i/crown "Design a 5 × 7 wedding invitation for Ada & Tunde, 12 June 2027, Lagos"]
   [i/pencil "Design a business card for Mira Chen, freelance photographer"]
   [i/drop "Give this board a warmer palette"]])

;; Threads by file, so switching sidebar tabs or pages keeps the conversation.
(defonce ^:private threads (atom {}))

(defn parse-events
  "Splits server-sent-event text into the complete events it holds and the
  unfinished rest. With `final?` the rest is read as an event too, for the
  end of a stream."
  ([buffer] (parse-events buffer false))
  ([buffer final?]
   ;; A JavaScript split keeps the empty piece after a trailing blank line,
   ;; which marks the last event as complete.
   (let [parts (vec (.split (str buffer) "\n\n"))
         done  (if final? parts (pop parts))
         rest  (if final? "" (peek parts))]
     [(into []
            (keep (fn [chunk]
                    (when-let [line (some #(when (str/starts-with? % "data: ") %) (str/lines chunk))]
                      (try
                        (js->clj (js/JSON.parse (subs line 6)) :keywordize-keys true)
                        (catch :default _ nil)))))
            done)
      rest])))

(defn- read-stream
  "Reads a streamed Kin turn, calling `on-event` for each event; resolves when it ends."
  [response on-event]
  (let [reader  (.getReader (.-body response))
        decoder (js/TextDecoder.)
        buffer  (volatile! "")]
    (letfn [(pump []
              (-> (.read reader)
                  (.then (fn [result]
                           (if (.-done result)
                             (let [[events _] (parse-events (str @buffer (.decode decoder)) true)]
                               (run! on-event events))
                             (let [[events rest] (parse-events (str @buffer (.decode decoder (.-value result) #js {:stream true})))]
                               (vreset! buffer rest)
                               (run! on-event events)
                               (pump)))))))]
      (pump))))

(defn- send-turn
  "Sends the conversation to Kin and streams the reply into the thread for `file-id`."
  [file-id token session-id messages]
  (let [update! (fn [f & args] (apply swap! threads update file-id f args))
        add-step (fn [thread step] (update thread :steps (fnil conj []) step))
        finish   (fn [thread text error]
                   (-> thread
                       (assoc :busy false :steps [] :controller nil)
                       (update :messages conj
                               (if error
                                 {:role "error" :content error}
                                 {:role "assistant" :content (if (str/blank? text) "Done." text)}))))
        controller (js/AbortController.)
        payload    #js {:messages (clj->js (filterv #(contains? #{"user" "assistant"} (:role %)) messages))
                        :sessionId session-id}
        headers    (cond-> #js {"Content-Type" "application/json"}
                     token (doto (unchecked-set "Authorization" (str "Bearer " token))))]
    (update! assoc :busy true :steps [] :controller controller)
    (-> (js/fetch (str kin-uri "chat")
                  #js {:method "POST"
                       :headers headers
                       :body (js/JSON.stringify payload)
                       :signal (.-signal controller)})
        (.then (fn [response]
                 (if (.-ok response)
                   (let [ended (volatile! false)]
                     (-> (read-stream response
                                      (fn [{:keys [type text summary error]}]
                                        (case type
                                          "tool"  (update! add-step summary)
                                          "done"  (do (vreset! ended true) (update! finish text nil))
                                          "error" (do (vreset! ended true) (update! finish nil error))
                                          nil)))
                         (.then (fn [_]
                                  (when-not @ended
                                    (update! finish nil "Kin stopped before answering. Try again."))))))
                   (-> (.json response)
                       (.then (fn [body]
                                (update! finish nil (or (unchecked-get body "error")
                                                        (str "Kin answered " (.-status response) ".")))))
                       (.catch (fn [_]
                                 (update! finish nil (str "Kin answered " (.-status response) "."))))))))
        (.catch (fn [cause]
                  (if (= "AbortError" (.-name cause))
                    (update! finish nil "Stopped.")
                    (update! finish nil "Kin can't be reached. Check that the Kin MCP server is running.")))))))

(mf/defc message*
  {::mf/private true}
  [{:keys [role content]}]
  [:> text* {:as "div"
             :typography "body-small"
             :class (stl/css-case :message true
                                  :from-me (= role "user")
                                  :from-kin (= role "assistant")
                                  :failed (= role "error"))}
   content])

(mf/defc connection-notice*
  {::mf/private true}
  [{:keys [mcp-state kin-available]}]
  (let [{:keys [enabled token-valid connection-status connection-requested]} mcp-state
        on-connect  (mf/use-fn #(st/emit! (mcp/connect-mcp)))
        on-settings (mf/use-fn #(st/emit! (rt/nav :settings-integrations)))]
    (cond
      (false? kin-available)
      [:div {:class (stl/css :notice)}
       [:> text* {:as "span" :typography "body-small" :class (stl/css :notice-text)}
        "Kin isn't switched on for this server yet."]]

      (not (and enabled token-valid))
      [:div {:class (stl/css :notice)}
       [:> text* {:as "span" :typography "body-small" :class (stl/css :notice-text)}
        "Kin needs a Kin MCP key to work on this file. "]
       [:button {:type "button" :class (stl/css :link-button) :on-click on-settings}
        "Create one."]]

      (not= "connected" connection-status)
      [:div {:class (stl/css :notice)}
       [:> text* {:as "span" :typography "body-small" :class (stl/css :notice-text)}
        (if connection-requested
          "Connecting Kin to this file…"
          "Kin isn't connected to this file. ")]
       (when-not connection-requested
         [:button {:type "button" :class (stl/css :link-button) :on-click on-connect}
          "Connect."])])))

(defn send-blocked-reason
  "Why a message can't be sent to Kin from here, or nil when it can (Kin
  is connected, or sending will connect it)."
  [kin-available {:keys [enabled token-valid]}]
  (cond
    (nil? kin-available)            "Checking Kin…"
    (false? kin-available)          "Kin isn't switched on for this server yet."
    (not (and enabled token-valid)) "Kin needs a Kin MCP key first: Settings › Integrations."
    :else                           nil))

(mf/defc ai-panel*
  [{:keys [class]}]
  (let [file        (mf/deref refs/file)
        file-id     (:id file)
        mcp-state   (mf/deref refs/mcp)
        all-threads (mf/deref threads)
        {:keys [messages busy steps controller]} (get all-threads file-id)

        ;; "chat" or "templates".
        view*       (mf/use-state "chat")
        view        @view*
        on-view     (mf/use-fn #(reset! view* (dom/get-data (dom/get-current-target %) "view")))

        kin-available* (mf/use-state nil)
        kin-available  @kin-available*
        draft*      (mf/use-state "")
        draft       @draft*
        scroll-ref  (mf/use-ref nil)
        prompt-ref  (mf/use-ref nil)

        connected?  (and (= "connected" (:connection-status mcp-state))
                         (true? kin-available))
        ;; Not connected yet, but sending can connect Kin first.
        can-connect? (and (true? kin-available)
                          (:enabled mcp-state)
                          (:token-valid mcp-state))
        blocked     (send-blocked-reason kin-available mcp-state)

        ;; A message sent before Kin was connected, waiting for it.
        queued*     (mf/use-state nil)
        queued      @queued*

        can-send?   (and (or connected? can-connect?)
                         (not busy)
                         (nil? queued)
                         (not (str/blank? draft)))

        submit
        (mf/use-fn
         (mf/deps connected? can-connect? queued busy draft messages file-id mcp-state)
         (fn [text]
           (let [text (str/trim (or text draft))]
             (when (and (or connected? can-connect?) (nil? queued) (not busy) (not (str/blank? text)))
               (let [messages (conj (vec messages) {:role "user" :content text})]
                 (swap! threads assoc-in [file-id :messages] messages)
                 (reset! draft* "")
                 (if connected?
                   (send-turn file-id (:token mcp-state) (:session-id mcp-state) messages)
                   (do
                     (reset! queued* messages)
                     (when-not (:connection-requested mcp-state)
                       (st/emit! (mcp/connect-mcp))))))))))

        on-submit
        (mf/use-fn
         (mf/deps submit)
         (fn [event]
           (dom/prevent-default event)
           (submit nil)))

        on-key-down
        (mf/use-fn
         (mf/deps submit)
         (fn [event]
           (when (and (= "Enter" (.-key event)) (not (.-shiftKey event)))
             (dom/prevent-default event)
             (submit nil))))

        ;; A suggestion fills the box for the person to edit and send.
        on-suggest
        (mf/use-fn
         (fn [event]
           (let [text (dom/get-data (dom/get-current-target event) "prompt")]
             (reset! draft* text)
             (when-let [node (mf/ref-val prompt-ref)]
               (dom/focus! node)))))

        ;; A kind fills the box with its usual size; a size chip swaps the size while
        ;; keeping whatever the person has typed after it.
        kind*       (mf/use-state nil)
        kind        @kind*
        size*       (mf/use-state nil)
        size        @size*
        prefix-ref  (mf/use-ref nil)

        fill-format
        (mf/use-fn
         (mf/deps draft)
         (fn [kind size]
           (let [prefix   (format-prompt kind size)
                 previous (mf/ref-val prefix-ref)
                 brief    (if (and previous (str/starts-with? draft previous))
                            (subs draft (count previous))
                            "")]
             (mf/set-ref-val! prefix-ref prefix)
             (reset! draft* (str prefix brief))
             (when-let [node (mf/ref-val prompt-ref)]
               (dom/focus! node)
               (let [end (count (str prefix brief))]
                 (.setSelectionRange node end end))))))

        on-kind
        (mf/use-fn
         (mf/deps fill-format)
         (fn [event]
           (let [id   (dom/get-data (dom/get-current-target event) "kind")
                 size (-> (some #(when (= id (:id %)) %) formats) :sizes first first)]
             (reset! kind* id)
             (reset! size* size)
             (fill-format id size))))

        on-size
        (mf/use-fn
         (mf/deps kind fill-format)
         (fn [event]
           (let [size (dom/get-data (dom/get-current-target event) "size")]
             (reset! size* size)
             (fill-format kind size))))

        on-stop
        (mf/use-fn
         (mf/deps controller)
         #(some-> controller .abort))

        on-clear
        (mf/use-fn
         (mf/deps file-id)
         (fn []
           (swap! threads dissoc file-id)
           (reset! kind* nil)
           (reset! size* nil)
           (mf/set-ref-val! prefix-ref nil)))]

    (mf/with-effect []
      (-> (js/fetch (str kin-uri "status"))
          (.then #(.json %))
          (.then #(reset! kin-available* (boolean (unchecked-get % "available"))))
          (.catch #(reset! kin-available* false))))

    ;; Sends the message that waited for Kin to connect.
    (mf/with-effect [connected? queued]
      (when (and connected? queued)
        (reset! queued* nil)
        (send-turn file-id (:token mcp-state) (:session-id mcp-state) queued)))

    ;; Gives the message back to edit if Kin doesn't connect in time.
    (mf/with-effect [queued]
      (when queued
        (let [timer (js/setTimeout
                     (fn []
                       (reset! queued* nil)
                       (swap! threads update-in [file-id :messages] #(vec (butlast %)))
                       (reset! draft* (:content (peek queued)))
                       (st/emit! (ntf/warn "Kin didn't connect to this file. Try Connect above, then send again.")))
                     45000)]
          #(js/clearTimeout timer))))

    (mf/with-effect [messages steps busy]
      (when-let [node (mf/ref-val scroll-ref)]
        (set! (.-scrollTop node) (.-scrollHeight node))))

    [:div {:class [class (stl/css :ai-panel)]}
     [:div {:class (stl/css :header)}
      [:> text* {:as "div" :typography "headline-small" :class (stl/css :header-title)} "Kin"]
      [:div {:class (stl/css :views) :role "tablist" :aria-label "Kin"}
       (for [[id label] [["chat" "Chat"] ["templates" "Templates"]]]
         [:button {:key id
                   :type "button"
                   :role "tab"
                   :aria-selected (= id view)
                   :class (stl/css-case :view true :view-active (= id view))
                   :data-view id
                   :on-click on-view}
          [:> text* {:as "span" :typography "body-small"} label]])]
      (when (and (= view "chat") (seq messages))
        [:> icon-button* {:variant "ghost"
                          :aria-label "New conversation"
                          :icon i/add
                          :disabled busy
                          :on-click on-clear}])]

     [:div {:class (stl/css :thread) :ref scroll-ref :aria-live "polite"}
      (cond
        (= view "templates")
        [:*
         [:> connection-notice* {:mcp-state mcp-state :kin-available kin-available}]
         [:> template-gallery* {:connected (= "connected" (:connection-status mcp-state))}]]

        (empty? messages)
        [:*
         [:div {:class (stl/css :empty)}
          [:> text* {:as "span" :typography "body-small" :class (stl/css :empty-text)}
           "Tell Kin what to make or change. It works on this file, and every change can be undone."]]
         [:> connection-notice* {:mcp-state mcp-state :kin-available kin-available}]
         [:> text* {:as "div" :typography "headline-small" :class (stl/css :section-title)} "Start something"]
         [:div {:class (stl/css :formats) :role "group" :aria-label "Start something"}
          (for [{:keys [id label icon sizes]} formats]
            [:button {:key id
                      :type "button"
                      :class (stl/css-case :format true :format-active (= id kind))
                      :aria-pressed (= id kind)
                      :data-kind id
                      :on-click on-kind}
             [:> icon* {:icon-id icon :size "m" :class (stl/css :format-icon)}]
             [:> text* {:as "span" :typography "body-medium" :class (stl/css :format-label)} label]
             [:> text* {:as "span" :typography "body-small" :class (stl/css :format-hint)}
              (str (ffirst sizes) " · " (count sizes) " sizes")]])]
         (when-let [{:keys [sizes]} (some #(when (= kind (:id %)) %) formats)]
           [:div {:class (stl/css :sizes) :role "group" :aria-label "Size"}
            (for [[name w h] sizes]
              [:button {:key name
                        :type "button"
                        :class (stl/css-case :size true :size-active (= name size))
                        :aria-pressed (= name size)
                        :title (str w " × " h)
                        :data-size name
                        :on-click on-size}
               [:> text* {:as "span" :typography "body-small"} name]])])
         [:> text* {:as "div" :typography "headline-small" :class (stl/css :section-title)} "Try"]
         [:ul {:class (stl/css :suggestions)}
          (for [[icon s] suggestions]
            [:li {:key s}
             [:button {:type "button"
                       :class (stl/css :suggestion)
                       :data-prompt s
                       :on-click on-suggest}
              [:> icon* {:icon-id icon :size "s" :class (stl/css :suggestion-icon)}]
              [:> text* {:as "span" :typography "body-medium" :class (stl/css :suggestion-text)} s]]])]]

        :else
        [:*
         (for [[idx m] (map-indexed vector messages)]
           [:> message* {:key idx :role (:role m) :content (:content m)}])
         (when-not busy
           [:> connection-notice* {:mcp-state mcp-state :kin-available kin-available}])])

      (when busy
        [:div {:class (stl/css :working)}
         [:span {:class (stl/css :working-dot)}]
         [:> text* {:as "span" :typography "body-small"} (or (last steps) "Thinking…")]])]

     [:form {:class (stl/css-case :composer true :hidden (= view "templates")) :on-submit on-submit}
      [:div {:class (stl/css :field)}
       [:textarea {:class (stl/css :prompt)
                   :ref prompt-ref
                   :rows 3
                   :value draft
                   :aria-label "Message Kin"
                   :placeholder (if kind
                                  "Say what it's for: the event, the offer, the names…"
                                  "Ask Kin to create or change something")
                   :on-key-down on-key-down
                   :on-change #(reset! draft* (dom/get-target-val %))}]
       (if busy
         [:> icon-button* {:variant "secondary"
                           :type "button"
                           :class (stl/css :send)
                           :aria-label "Stop"
                           :icon i/close
                           :on-click on-stop}]
         [:> icon-button* {:variant "primary"
                           :type "submit"
                           :class (stl/css :send)
                           :aria-label (if (and queued (not connected?)) "Connecting Kin…" "Send")
                           :icon i/arrow-up
                           :disabled (not can-send?)}])]
      (cond
        (and queued (not connected?))
        [:> text* {:as "div" :typography "body-small" :class (stl/css :composer-hint)}
         "Connecting Kin to this file, then sending…"]

        (and blocked (not (str/blank? draft)))
        [:> text* {:as "div" :typography "body-small" :class (stl/css :composer-hint)}
         blocked])]]))
