Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
q = Chr(34)
python = folder & "\venv\Scripts\python.exe"
logFile = folder & "\storage\web_start.log"
If Not fso.FileExists(python) Then
    MsgBox "EduVision is not installed yet. Run INSTALLER.bat once.", vbExclamation, "EduVision"
Else
    ' Starts the server without a console, then opens the application in the browser.
    shell.CurrentDirectory = folder
    code = shell.Run("cmd /c " & q & q & python & q & " scripts\open_web.py > " & q & logFile & q & " 2>&1" & q, 0, True)
    If code <> 0 Then MsgBox "EduVision AI could not start." & vbCrLf & "Details: " & logFile, vbExclamation, "EduVision"
End If
