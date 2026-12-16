!macro customInstall
  ; Register Zip Arcade friendly protocol identity so browsers display "Zip Arcade" instead of "Electron"
  WriteRegStr HKCU "Software\Classes\ziparcade" "" "URL:Zip Arcade"
  WriteRegStr HKCU "Software\Classes\ziparcade" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\ziparcade" "FriendlyTypeName" "Zip Arcade"
  WriteRegStr HKCU "Software\Classes\ziparcade\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr HKCU "Software\Classes\ziparcade\Application" "ApplicationName" "Zip Arcade"
  WriteRegStr HKCU "Software\Classes\ziparcade\Application" "ApplicationDescription" "Zip Arcade — Gaming Download Manager"
  WriteRegStr HKCU "Software\Classes\ziparcade\Application" "ApplicationCompany" "Zip Arcade"
  WriteRegStr HKCU "Software\Classes\ziparcade\Application" "ApplicationIcon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr HKCU "Software\Classes\ziparcade\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "Zip Arcade"
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\ziparcade"
  DeleteRegKey HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
!macroend
