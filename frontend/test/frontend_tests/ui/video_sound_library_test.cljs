;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns frontend-tests.ui.video-sound-library-test
  (:require
   [app.main.ui.workspace.video.sound-library :as sl]
   [cljs.test :as t :include-macros true]))

(t/deftest search-matches-labels
  (t/is (sl/sound-matches? "Warm pad" ""))
  (t/is (sl/sound-matches? "Warm pad" nil))
  (t/is (sl/sound-matches? "Warm pad" "  PAD "))
  (t/is (not (sl/sound-matches? "Warm pad" "drum"))))

(t/deftest speech-is-named-by-its-first-words
  (t/is (= "Welcome to Ostrae, where every.wav"
           (sl/speech-name "  Welcome to Ostrae, where every brief lands ")))
  (t/is (= "Speech.wav" (sl/speech-name "   "))))
