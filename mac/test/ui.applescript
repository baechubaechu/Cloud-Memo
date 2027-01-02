-- 시험용: 맥이 띄운 창의 단추와 글을 적거나(dump), 이름으로 단추를 누른다(press).
on run argv
	set what to item 1 of argv
	set procName to item 2 of argv
	if what is "dump" then return dump(procName)
	if what is "press" then return press(procName, item 3 of argv)
end run

on dump(procName)
	set report to ""
	tell application "System Events"
		if not (exists process procName) then return procName & ": not running"
		tell process procName
			repeat with w in windows
				set report to report & procName & " window: " & (name of w as text) & linefeed
				try
					set everything to entire contents of w
					set report to report & "  " & (count of everything) & " elements" & linefeed
					repeat with e in everything
						try
							set c to class of e as text
							if c is not in {"group", "scroll area", "image", "UI element", "splitter group", "scroll bar", "value indicator", "row", "column", "table", "outline", "list", "toolbar", "splitter"} then
								set n to ""
								try
									set n to name of e as text
								end try
								set d to ""
								try
									set d to description of e as text
								end try
								set v to ""
								try
									set v to value of e as text
								end try
								set report to report & "  " & c & " | " & n & " | " & d & " | " & v & linefeed
							end if
						end try
					end repeat
				on error message
					set report to report & "  error: " & message & linefeed
				end try
			end repeat
		end tell
	end tell
	return report
end dump

on press(procName, wanted)
	tell application "System Events"
		if not (exists process procName) then return "not running"
		tell process procName
			repeat with w in windows
				repeat with e in (entire contents of w)
					try
						if (class of e as text) is in {"button", "UI element", "group", "static text"} then
							set n to ""
							try
								set n to name of e as text
							end try
							set d to ""
							try
								set d to description of e as text
							end try
							if n is wanted or d is wanted then
								click e
								return "pressed"
							end if
						end if
					end try
				end repeat
			end repeat
		end tell
	end tell
	return "not found"
end press
